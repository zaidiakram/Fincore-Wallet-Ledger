"""FinCore analytics service: app setup, request ids, JSON logs and the standard error format."""

import json
import logging
import re
import time
import uuid

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.api import router as calculations_router
from app.risk_api import router as risk_router
from app.calculations import CalculationError
from app.config import get_settings

SAFE_REQUEST_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
logging.basicConfig(level=logging.INFO, format="%(message)s")
logger = logging.getLogger("fincore.analytics")


def log(level: str, msg: str, **fields) -> None:
    logger.log(getattr(logging, level.upper()), json.dumps({"level": level, "msg": msg, **fields}))


def error_response(request: Request, status: int, code: str, message: str, details=None) -> JSONResponse:
    """Same error shape as the Express backend. Never includes a stack trace."""
    error = {"code": code, "message": message}
    if details is not None:
        error["details"] = details
    return JSONResponse(
        status_code=status,
        content={"error": error, "requestId": getattr(request.state, "request_id", None)},
    )


def create_app() -> FastAPI:
    get_settings()  # fail fast at startup if configuration is missing
    app = FastAPI(title="FinCore Analytics Service", version="0.1.0")

    @app.middleware("http")
    async def request_context(request: Request, call_next):
        incoming = request.headers.get("x-request-id")
        request_id = incoming if incoming and SAFE_REQUEST_ID.match(incoming) else str(uuid.uuid4())
        request.state.request_id = request_id
        start = time.perf_counter()
        response = await call_next(request)
        response.headers["X-Request-Id"] = request_id
        log("info", "request", requestId=request_id, method=request.method, path=request.url.path,
            status=response.status_code, durationMs=round((time.perf_counter() - start) * 1000, 2))
        return response

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        details = [{"path": ".".join(str(p) for p in e["loc"][1:]), "message": e["msg"]} for e in exc.errors()]
        return error_response(request, 400, "VALIDATION_ERROR", "Invalid request", details)

    @app.exception_handler(CalculationError)
    async def calculation_error(request: Request, exc: CalculationError):
        return error_response(request, 422, "CALCULATION_ERROR", str(exc))

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request: Request, exc: StarletteHTTPException):
        codes = {401: "UNAUTHENTICATED", 403: "FORBIDDEN", 404: "NOT_FOUND", 405: "METHOD_NOT_ALLOWED"}
        return error_response(request, exc.status_code, codes.get(exc.status_code, "HTTP_ERROR"), str(exc.detail))

    @app.exception_handler(Exception)
    async def unexpected_error(request: Request, exc: Exception):
        log("error", "unhandled error", requestId=getattr(request.state, "request_id", None), error=type(exc).__name__)
        return error_response(request, 500, "INTERNAL_ERROR", "Something went wrong")

    @app.get("/health")
    def health(request: Request) -> dict:
        return {"data": {"status": "ok"}, "requestId": request.state.request_id}

    @app.get("/ready")
    def ready(request: Request) -> dict:
        return {"data": {"status": "ready"}, "requestId": request.state.request_id}

    app.include_router(calculations_router)
    app.include_router(risk_router)
    return app


app = create_app()