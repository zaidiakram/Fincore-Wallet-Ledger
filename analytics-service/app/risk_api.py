"""Risk analytics endpoints. Every response carries the decision-support disclaimer."""

from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import AwareDatetime, Field

from app import risk
from app.api import Envelope, PositiveMinor, StrictModel, require_internal_token, wrap

router = APIRouter(prefix="/v1/risk", dependencies=[Depends(require_internal_token)])


class TransactionIn(StrictModel):
    id: str = Field(min_length=1, max_length=100)
    customer_id: str = Field(min_length=1, max_length=100)
    type: Literal["transfer_out", "transfer_in", "deposit", "withdrawal"]
    amount_minor: PositiveMinor
    occurred_at: AwareDatetime  # must include a timezone, e.g. 2026-12-01T10:00:00+05:30
    status: Literal["completed", "failed"] = "completed"
    counterparty_id: str | None = Field(default=None, max_length=100)

    def to_domain(self) -> risk.Transaction:
        return risk.Transaction(
            self.id, self.customer_id, self.type, int(self.amount_minor),
            self.occurred_at, self.status, self.counterparty_id,
        )


class TransactionsRequest(StrictModel):
    transactions: list[TransactionIn] = Field(max_length=50_000)


class FlagOut(StrictModel):
    code: str
    reason: str
    weight: int
    transaction_ids: list[str]


class CustomerRiskOut(StrictModel):
    customer_id: str
    score: int
    level: Literal["low", "medium", "high"]
    transaction_count: int
    flags: list[FlagOut]


def to_out(c: risk.CustomerRisk) -> CustomerRiskOut:
    return CustomerRiskOut(
        customer_id=c.customer_id,
        score=c.score,
        level=c.level,
        transaction_count=c.transaction_count,
        flags=[FlagOut(code=f.code, reason=f.reason, weight=f.weight, transaction_ids=list(f.transaction_ids))
               for f in c.flags],
    )


class AssessResponse(StrictModel):
    disclaimer: str
    customers: list[CustomerRiskOut]


class ReportResponse(StrictModel):
    disclaimer: str
    transaction_count: int
    completed_volume_minor: str
    failed_transfer_rate_percent: str
    customers_by_level: dict[str, int]
    flags_by_code: dict[str, int]
    top_customers: list[CustomerRiskOut]


@router.post("/assess", response_model=Envelope[AssessResponse])
def assess(body: TransactionsRequest, request: Request) -> dict:
    results = risk.assess(t.to_domain() for t in body.transactions)
    return wrap(request, AssessResponse(disclaimer=risk.DISCLAIMER, customers=[to_out(c) for c in results]))


@router.post("/report", response_model=Envelope[ReportResponse])
def report(body: TransactionsRequest, request: Request) -> dict:
    r = risk.operations_report(t.to_domain() for t in body.transactions)
    return wrap(request, ReportResponse(
        disclaimer=risk.DISCLAIMER,
        transaction_count=r.transaction_count,
        completed_volume_minor=str(r.completed_volume_minor),
        failed_transfer_rate_percent=r.failed_transfer_rate_percent,
        customers_by_level=r.customers_by_level,
        flags_by_code=r.flags_by_code,
        top_customers=[to_out(c) for c in r.top_customers],
    ))