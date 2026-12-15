

from __future__ import annotations

from bisect import bisect_right
from collections import Counter, defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import ROUND_HALF_EVEN, Decimal
from typing import Literal

from app.calculations import CalculationError

TxType = Literal["transfer_out", "transfer_in", "deposit", "withdrawal"]
TxStatus = Literal["completed", "failed"]
Level = Literal["low", "medium", "high"]

DISCLAIMER = (
    "Risk scores are decision support for trained operations staff. They are not proof of "
    "fraud and must not trigger automatic action against a customer without human review."
)

WEIGHTS = {
    "HIGH_VELOCITY": 30,
    "AMOUNT_SPIKE": 25,
    "NEW_COUNTERPARTY_LARGE": 20,
    "REPEATED_FAILURES": 15,
    "RAPID_PASS_THROUGH": 35,
}


@dataclass(frozen=True)
class Transaction:
    id: str
    customer_id: str
    type: TxType
    amount_minor: int
    occurred_at: datetime
    status: TxStatus = "completed"
    counterparty_id: str | None = None


@dataclass(frozen=True)
class RiskRules:
    velocity_window: timedelta = timedelta(minutes=10)
    velocity_max_transfers: int = 5
    spike_multiplier: int = 5
    spike_min_history: int = 5
    spike_min_amount_minor: int = 1_000_000  # INR 10,000
    new_counterparty_large_minor: int = 5_000_000  # INR 50,000
    failed_window: timedelta = timedelta(hours=1)
    failed_max: int = 3
    pass_through_window: timedelta = timedelta(minutes=30)
    pass_through_percent: int = 80
    pass_through_min_minor: int = 1_000_000  # INR 10,000


DEFAULT_RULES = RiskRules()


@dataclass(frozen=True)
class Flag:
    code: str
    reason: str
    transaction_ids: tuple[str, ...]
    weight: int


@dataclass(frozen=True)
class CustomerRisk:
    customer_id: str
    score: int
    level: Level
    flags: tuple[Flag, ...]
    transaction_count: int


def level_for(score: int) -> Level:
    if score >= 50:
        return "high"
    if score >= 20:
        return "medium"
    return "low"


def _flag(code: str, reason: str, txs: Iterable[Transaction]) -> Flag:
    return Flag(code, reason, tuple(t.id for t in txs), WEIGHTS[code])


def _minutes(d: timedelta) -> int:
    return int(d.total_seconds() // 60)


# ---------------------------------------------------------------- rules
# Each rule receives ONE customer's transactions sorted by time.

def high_velocity(txs: list[Transaction], r: RiskRules) -> Flag | None:
    """More than N outgoing transfers inside a sliding time window."""
    outs = [t for t in txs if t.type == "transfer_out"]
    start = 0
    for end, t in enumerate(outs):
        while t.occurred_at - outs[start].occurred_at > r.velocity_window:
            start += 1
        if end - start + 1 > r.velocity_max_transfers:
            window = outs[start : end + 1]
            return _flag(
                "HIGH_VELOCITY",
                f"{len(window)} outgoing transfers within {_minutes(r.velocity_window)} minutes "
                f"(normal limit {r.velocity_max_transfers})",
                window,
            )
    return None


def amount_spike(txs: list[Transaction], r: RiskRules) -> Flag | None:
    """A transfer much larger than this customer's own usual transfers."""
    history: list[int] = []
    spikes: list[Transaction] = []
    for t in txs:
        if t.type != "transfer_out" or t.status != "completed":
            continue
        if len(history) >= r.spike_min_history:
            usual = sorted(history)[len(history) // 2]  # median (integers only, no floats)
            if t.amount_minor >= max(usual * r.spike_multiplier, r.spike_min_amount_minor):
                spikes.append(t)
        history.append(t.amount_minor)
    if not spikes:
        return None
    return _flag(
        "AMOUNT_SPIKE",
        f"{len(spikes)} transfer(s) at least {r.spike_multiplier}x the customer's usual amount",
        spikes,
    )


def new_counterparty_large(txs: list[Transaction], r: RiskRules) -> Flag | None:
    """A large transfer to a counterparty this customer has never dealt with before."""
    seen: set[str] = set()
    hits: list[Transaction] = []
    for t in txs:
        if (
            t.type == "transfer_out"
            and t.status == "completed"
            and t.counterparty_id
            and t.counterparty_id not in seen
            and t.amount_minor >= r.new_counterparty_large_minor
        ):
            hits.append(t)
        if t.counterparty_id:
            seen.add(t.counterparty_id)
    if not hits:
        return None
    return _flag("NEW_COUNTERPARTY_LARGE", f"{len(hits)} large transfer(s) to a counterparty never seen before", hits)


def repeated_failures(txs: list[Transaction], r: RiskRules) -> Flag | None:
    """Several failed transfers in a short time (possible balance probing)."""
    failed = [t for t in txs if t.type == "transfer_out" and t.status == "failed"]
    start = 0
    for end, t in enumerate(failed):
        while t.occurred_at - failed[start].occurred_at > r.failed_window:
            start += 1
        if end - start + 1 >= r.failed_max:
            window = failed[start : end + 1]
            return _flag(
                "REPEATED_FAILURES",
                f"{len(window)} failed transfers within {_minutes(r.failed_window)} minutes",
                window,
            )
    return None


def rapid_pass_through(txs: list[Transaction], r: RiskRules) -> Flag | None:
    """Money comes in and most of it leaves again quickly (possible money mule)."""
    outs = [t for t in txs if t.type == "transfer_out" and t.status == "completed"]
    out_times = [t.occurred_at for t in outs]
    for t in txs:
        if t.type not in ("transfer_in", "deposit") or t.status != "completed":
            continue
        if t.amount_minor < r.pass_through_min_minor:
            continue
        lo = bisect_right(out_times, t.occurred_at)
        hi = bisect_right(out_times, t.occurred_at + r.pass_through_window)
        leaving = outs[lo:hi]
        left = sum(o.amount_minor for o in leaving)
        # integer comparison: left / received >= percent / 100
        if leaving and left * 100 >= t.amount_minor * r.pass_through_percent:
            return _flag(
                "RAPID_PASS_THROUGH",
                f"{left} of {t.amount_minor} paise received left again within "
                f"{_minutes(r.pass_through_window)} minutes",
                [t, *leaving],
            )
    return None


RULES = (high_velocity, amount_spike, new_counterparty_large, repeated_failures, rapid_pass_through)


# ---------------------------------------------------------------- assessment
def assess(transactions: Iterable[Transaction], rules: RiskRules = DEFAULT_RULES) -> list[CustomerRisk]:
    """Scores every customer. Highest risk first."""
    by_customer: dict[str, list[Transaction]] = defaultdict(list)
    for t in transactions:
        if t.amount_minor <= 0:
            raise CalculationError("transaction amounts must be positive")
        if t.occurred_at.tzinfo is None:
            raise CalculationError("occurred_at must include a timezone")
        by_customer[t.customer_id].append(t)

    results: list[CustomerRisk] = []
    for customer_id, txs in by_customer.items():
        txs.sort(key=lambda t: (t.occurred_at, t.id))
        flags = tuple(f for rule in RULES if (f := rule(txs, rules)) is not None)
        score = min(100, sum(f.weight for f in flags))
        results.append(CustomerRisk(customer_id, score, level_for(score), flags, len(txs)))

    results.sort(key=lambda c: (-c.score, c.customer_id))
    return results


# ---------------------------------------------------------------- operations report
@dataclass(frozen=True)
class OperationsReport:
    transaction_count: int
    completed_volume_minor: int
    failed_transfer_rate_percent: str
    customers_by_level: dict[str, int]
    flags_by_code: dict[str, int]
    top_customers: list[CustomerRisk]


def operations_report(
    transactions: Iterable[Transaction], rules: RiskRules = DEFAULT_RULES, top: int = 10
) -> OperationsReport:
    txs = list(transactions)
    results = assess(txs, rules)

    outs = [t for t in txs if t.type == "transfer_out"]
    failed = sum(1 for t in outs if t.status == "failed")
    rate = Decimal(0) if not outs else Decimal(failed) * 100 / Decimal(len(outs))

    levels = Counter(c.level for c in results)
    flag_counts = Counter(f.code for c in results for f in c.flags)
    return OperationsReport(
        transaction_count=len(txs),
        completed_volume_minor=sum(t.amount_minor for t in txs if t.status == "completed"),
        failed_transfer_rate_percent=str(rate.quantize(Decimal("0.01"), rounding=ROUND_HALF_EVEN)),
        customers_by_level={lvl: levels.get(lvl, 0) for lvl in ("low", "medium", "high")},
        flags_by_code=dict(sorted(flag_counts.items())),
        top_customers=[c for c in results if c.score > 0][:top],
    )