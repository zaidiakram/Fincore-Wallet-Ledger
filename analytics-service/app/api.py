"""HTTP endpoints for the calculations.

Money and rates must be sent as STRINGS. A JSON number like 0.04 becomes a
binary float and loses precision, so numbers are rejected with 400.
"""

import hmac
from decimal import Decimal
from typing import Annotated, Generic, Literal, TypeVar

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from app import calculations as calc
from app.config import Settings, get_settings

Minor = Annotated[str, Field(pattern=r"^(0|[1-9]\d{0,17})$", examples=["250000"])]
PositiveMinor = Annotated[str, Field(pattern=r"^[1-9]\d{0,17}$", examples=["250000"])]
Rate = Annotated[str, Field(pattern=r"^\d{1,2}(\.\d{1,10})?$", examples=["0.04"])]

T = TypeVar("T")


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")  # unknown fields are rejected


class Envelope(BaseModel, Generic[T]):
    """Same response shape as the Express backend: { data, requestId }."""

    data: T
    requestId: str


def wrap(request: Request, data: BaseModel) -> dict:
    return {"data": data, "requestId": request.state.request_id}


def require_internal_token(
    settings: Annotated[Settings, Depends(get_settings)],
    x_internal_token: Annotated[str | None, Header()] = None,
) -> None:
    """Service-to-service auth: only the backend knows this shared token."""
    if not x_internal_token or not hmac.compare_digest(
        x_internal_token.encode(), settings.internal_api_token.encode()
    ):
        raise HTTPException(status_code=401, detail="Missing or invalid internal token")


router = APIRouter(prefix="/v1/calculations", dependencies=[Depends(require_internal_token)])


# ---------------------------------------------------------------- fees
class FeeQuoteRequest(StrictModel):
    amount_minor: PositiveMinor


class FeeQuoteResponse(StrictModel):
    amount_minor: str
    fee_minor: str
    total_debit_minor: str
    fee_display: str
    rule: str


@router.post("/fees/quote", response_model=Envelope[FeeQuoteResponse])
def quote_fee(body: FeeQuoteRequest, request: Request) -> dict:
    amount = int(body.amount_minor)
    fee = calc.transfer_fee(amount)
    s = calc.DEFAULT_FEE_SCHEDULE
    return wrap(request, FeeQuoteResponse(
        amount_minor=str(amount),
        fee_minor=str(fee),
        total_debit_minor=str(amount + fee),
        fee_display=calc.to_major(fee),
        rule=f"{(s.rate * 100).normalize()}% rounded half-up, min {calc.to_major(s.min_minor)}, "
             f"max {calc.to_major(s.max_minor)}",
    ))


# ---------------------------------------------------------------- interest
class InterestRequest(StrictModel):
    daily_balances_minor: list[Minor] = Field(min_length=1, max_length=calc.MAX_INTEREST_DAYS)
    annual_rate: Rate


class InterestResponse(StrictModel):
    interest_minor: str
    interest_display: str
    days: int
    annual_rate: str
    day_count_basis: str
    rounding: str


@router.post("/interest", response_model=Envelope[InterestResponse])
def calculate_interest(body: InterestRequest, request: Request) -> dict:
    interest = calc.accrued_interest([int(b) for b in body.daily_balances_minor], Decimal(body.annual_rate))
    return wrap(request, InterestResponse(
        interest_minor=str(interest),
        interest_display=calc.to_major(interest),
        days=len(body.daily_balances_minor),
        annual_rate=body.annual_rate,
        day_count_basis="ACT/365 Fixed",
        rounding="ROUND_HALF_EVEN, once per period",
    ))


# ---------------------------------------------------------------- statements
class StatementEntry(StrictModel):
    direction: Literal["debit", "credit"]
    amount_minor: PositiveMinor


class StatementRequest(StrictModel):
    opening_balance_minor: Minor
    entries: list[StatementEntry] = Field(max_length=10_000)
    ledger_closing_minor: Minor | None = None


class StatementResponse(StrictModel):
    opening_balance_minor: str
    total_credits_minor: str
    total_debits_minor: str
    closing_balance_minor: str
    entry_count: int
    matches_ledger: bool | None


@router.post("/statements/summary", response_model=Envelope[StatementResponse])
def statement_summary(body: StatementRequest, request: Request) -> dict:
    s = calc.summarize_statement(
        int(body.opening_balance_minor),
        [(e.direction, int(e.amount_minor)) for e in body.entries],
        None if body.ledger_closing_minor is None else int(body.ledger_closing_minor),
    )
    return wrap(request, StatementResponse(
        opening_balance_minor=str(s.opening_minor),
        total_credits_minor=str(s.total_credits_minor),
        total_debits_minor=str(s.total_debits_minor),
        closing_balance_minor=str(s.closing_minor),
        entry_count=s.entry_count,
        matches_ledger=s.matches_ledger,
    ))


# ---------------------------------------------------------------- reconciliation
class RecordIn(StrictModel):
    reference: str = Field(min_length=1, max_length=100)
    amount_minor: Minor


class ReconciliationRequest(StrictModel):
    ledger: list[RecordIn] = Field(max_length=100_000)
    provider: list[RecordIn] = Field(max_length=100_000)


class MismatchOut(StrictModel):
    reference: str
    ledger_minor: str
    provider_minor: str
    difference_minor: str


class ReconciliationResponse(StrictModel):
    is_clean: bool
    matched_count: int
    amount_mismatches: list[MismatchOut]
    missing_in_provider: list[str]
    missing_in_ledger: list[str]
    duplicate_references: list[str]
    ledger_total_minor: str
    provider_total_minor: str
    difference_minor: str


@router.post("/reconciliation", response_model=Envelope[ReconciliationResponse])
def reconciliation(body: ReconciliationRequest, request: Request) -> dict:
    r = calc.reconcile(
        [calc.Record(x.reference, int(x.amount_minor)) for x in body.ledger],
        [calc.Record(x.reference, int(x.amount_minor)) for x in body.provider],
    )
    return wrap(request, ReconciliationResponse(
        is_clean=r.is_clean,
        matched_count=len(r.matched),
        amount_mismatches=[
            MismatchOut(
                reference=m.reference,
                ledger_minor=str(m.ledger_minor),
                provider_minor=str(m.provider_minor),
                difference_minor=str(m.difference_minor),
            )
            for m in r.amount_mismatches
        ],
        missing_in_provider=r.missing_in_provider,
        missing_in_ledger=r.missing_in_ledger,
        duplicate_references=r.duplicate_references,
        ledger_total_minor=str(r.ledger_total_minor),
        provider_total_minor=str(r.provider_total_minor),
        difference_minor=str(r.difference_minor),
    ))