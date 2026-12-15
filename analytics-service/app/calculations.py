"""FinCore financial calculations.

Rules used everywhere in this module:
- Money is an int in minor units (paise): 250000 == INR 2,500.00.
- Rates are Decimal, created from strings. Binary floats are never used.
- Rounding is explicit and documented per calculation.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from decimal import ROUND_HALF_EVEN, ROUND_HALF_UP, Decimal, localcontext
from typing import Literal

DAY_COUNT_BASIS = 365  
MAX_INTEREST_DAYS = 366
PRECISION = 50  
ONE_PAISA = Decimal("1")

Direction = Literal["debit", "credit"]


class CalculationError(ValueError):
    """Input has the right shape but breaks a business rule."""


def _round_to_paise(value: Decimal, rounding: str) -> int:
    return int(value.quantize(ONE_PAISA, rounding=rounding))


def to_major(minor: int) -> str:
    """Display helper: 12345 -> '123.45', -50 -> '-0.50'."""
    sign = "-" if minor < 0 else ""
    rupees, paise = divmod(abs(minor), 100)
    return f"{sign}{rupees}.{paise:02d}"


# ---------------------------------------------------------------- fees
@dataclass(frozen=True)
class FeeSchedule:
    rate: Decimal = Decimal("0.0050")  # 0.50 %
    fixed_minor: int = 0
    min_minor: int = 100  # INR 1.00
    max_minor: int = 5000  # INR 50.00

    def __post_init__(self) -> None:
        if not isinstance(self.rate, Decimal):
            raise CalculationError("rate must be a Decimal, not a float")
        if not Decimal(0) <= self.rate <= Decimal(1):
            raise CalculationError("rate must be between 0 and 1")
        if min(self.fixed_minor, self.min_minor, self.max_minor) < 0:
            raise CalculationError("fee amounts cannot be negative")
        if self.min_minor > self.max_minor:
            raise CalculationError("minimum fee cannot be greater than maximum fee")


DEFAULT_FEE_SCHEDULE = FeeSchedule()


def transfer_fee(amount_minor: int, schedule: FeeSchedule = DEFAULT_FEE_SCHEDULE) -> int:
    """fee = round_half_up(amount * rate) + fixed, then kept between min and max."""
    if amount_minor <= 0:
        raise CalculationError("amount must be positive")
    with localcontext() as ctx:
        ctx.prec = PRECISION
        percentage_part = _round_to_paise(Decimal(amount_minor) * schedule.rate, ROUND_HALF_UP)
    fee = percentage_part + schedule.fixed_minor
    return max(schedule.min_minor, min(fee, schedule.max_minor))


# ---------------------------------------------------------------- interest
def accrued_interest(daily_balances_minor: Iterable[int], annual_rate: Decimal) -> int:
    """Simple daily interest, ACT/365 Fixed.

    Each day's exact interest is added up WITHOUT rounding, then the total is
    rounded ONCE with ROUND_HALF_EVEN. Rounding every day would lose money.
    """
    balances = list(daily_balances_minor)
    if not balances:
        raise CalculationError("at least one daily balance is required")
    if len(balances) > MAX_INTEREST_DAYS:
        raise CalculationError(f"at most {MAX_INTEREST_DAYS} days per calculation")
    if not isinstance(annual_rate, Decimal):
        raise CalculationError("annual_rate must be a Decimal, not a float")
    if not Decimal(0) <= annual_rate <= Decimal(1):
        raise CalculationError("annual_rate must be between 0 and 1")
    if any(b < 0 for b in balances):
        raise CalculationError("balances cannot be negative")

    with localcontext() as ctx:
        ctx.prec = PRECISION
        total = sum((Decimal(b) * annual_rate / DAY_COUNT_BASIS for b in balances), Decimal(0))
        return _round_to_paise(total, ROUND_HALF_EVEN)


# ---------------------------------------------------------------- statements
@dataclass(frozen=True)
class StatementSummary:
    opening_minor: int
    total_credits_minor: int
    total_debits_minor: int
    closing_minor: int
    entry_count: int
    matches_ledger: bool | None  # None when no ledger closing balance was given


def summarize_statement(
    opening_minor: int,
    entries: Iterable[tuple[Direction, int]],
    ledger_closing_minor: int | None = None,
) -> StatementSummary:
    """Wallet view: credit = money in, debit = money out. closing = opening + credits - debits."""
    credits = debits = count = 0
    for direction, amount in entries:
        if amount <= 0:
            raise CalculationError("entry amounts must be positive")
        if direction == "credit":
            credits += amount
        elif direction == "debit":
            debits += amount
        else:
            raise CalculationError(f"unknown direction: {direction!r}")
        count += 1

    closing = opening_minor + credits - debits
    matches = None if ledger_closing_minor is None else closing == ledger_closing_minor
    return StatementSummary(opening_minor, credits, debits, closing, count, matches)


# ---------------------------------------------------------------- reconciliation
@dataclass(frozen=True)
class Record:
    reference: str
    amount_minor: int


@dataclass(frozen=True)
class AmountMismatch:
    reference: str
    ledger_minor: int
    provider_minor: int
    difference_minor: int  


@dataclass(frozen=True)
class ReconciliationResult:
    matched: list[str]
    amount_mismatches: list[AmountMismatch]
    missing_in_provider: list[str]  # in our ledger, provider has no record
    missing_in_ledger: list[str]  # provider has it, our ledger does not
    duplicate_references: list[str]  # same reference seen more than once
    ledger_total_minor: int
    provider_total_minor: int
    difference_minor: int = field(default=0)  # provider_total - ledger_total

    @property
    def is_clean(self) -> bool:
        return not (
            self.amount_mismatches
            or self.missing_in_provider
            or self.missing_in_ledger
            or self.duplicate_references
        )


def reconcile(ledger: Iterable[Record], provider: Iterable[Record]) -> ReconciliationResult:
    """Compares our ledger records with the payment provider's records by reference."""
    ledger_list, provider_list = list(ledger), list(provider)
    duplicates: set[str] = set()

    def index(records: list[Record]) -> dict[str, int]:
        result: dict[str, int] = {}
        for r in records:
            if r.amount_minor < 0:
                raise CalculationError("record amounts cannot be negative")
            if r.reference in result:
                duplicates.add(r.reference)
            else:
                result[r.reference] = r.amount_minor
        return result

    ours, theirs = index(ledger_list), index(provider_list)

    matched: list[str] = []
    mismatches: list[AmountMismatch] = []
    for ref in sorted(ours.keys() & theirs.keys()):
        if ours[ref] == theirs[ref]:
            matched.append(ref)
        else:
            mismatches.append(AmountMismatch(ref, ours[ref], theirs[ref], theirs[ref] - ours[ref]))

    ledger_total = sum(r.amount_minor for r in ledger_list)
    provider_total = sum(r.amount_minor for r in provider_list)
    return ReconciliationResult(
        matched=matched,
        amount_mismatches=mismatches,
        missing_in_provider=sorted(ours.keys() - theirs.keys()),
        missing_in_ledger=sorted(theirs.keys() - ours.keys()),
        duplicate_references=sorted(duplicates),
        ledger_total_minor=ledger_total,
        provider_total_minor=provider_total,
        difference_minor=provider_total - ledger_total,
    )