from decimal import Decimal

import pytest

from app.calculations import (
    CalculationError,
    FeeSchedule,
    Record,
    accrued_interest,
    reconcile,
    summarize_statement,
    to_major,
    transfer_fee,
)

NO_CAPS = dict(min_minor=0, max_minor=10**12)


# ---------------------------------------------------------------- display
@pytest.mark.parametrize(
    ("minor", "expected"),
    [(0, "0.00"), (5, "0.05"), (12345, "123.45"), (-50, "-0.50"), (10**15, "10000000000000.00")],
)
def test_to_major(minor, expected):
    assert to_major(minor) == expected


def test_float_is_wrong_and_decimal_is_right():
    # Why this module never uses float
    assert 0.1 + 0.2 != 0.3
    assert Decimal("0.1") + Decimal("0.2") == Decimal("0.3")


# ---------------------------------------------------------------- fees
def test_default_fee_is_half_a_percent():
    assert transfer_fee(250_000) == 1_250  # INR 2,500 -> INR 12.50


@pytest.mark.parametrize(
    ("amount", "expected"),
    [(300, 2), (100, 1), (99, 0), (500, 3)],  # 1.5 -> 2, 0.5 -> 1, 0.495 -> 0, 2.5 -> 3
)
def test_fee_rounds_half_up(amount, expected):
    assert transfer_fee(amount, FeeSchedule(rate=Decimal("0.005"), **NO_CAPS)) == expected


def test_fee_minimum_and_maximum():
    assert transfer_fee(1_000) == 100  # 5 paise -> raised to minimum INR 1.00
    assert transfer_fee(10_000_000) == 5_000  # 50,000 paise -> capped at INR 50.00


def test_fixed_part_is_added_before_caps():
    schedule = FeeSchedule(rate=Decimal("0.01"), fixed_minor=200, **NO_CAPS)
    assert transfer_fee(1_000, schedule) == 210


def test_zero_rate_schedule():
    assert transfer_fee(123_456, FeeSchedule(rate=Decimal("0"), **NO_CAPS)) == 0


@pytest.mark.parametrize("amount", [0, -1])
def test_fee_rejects_non_positive_amounts(amount):
    with pytest.raises(CalculationError):
        transfer_fee(amount)


@pytest.mark.parametrize(
    "kwargs",
    [
        dict(rate=Decimal("1.5")),
        dict(rate=Decimal("-0.1")),
        dict(rate=0.005),  # float is rejected
        dict(min_minor=600, max_minor=500),
        dict(fixed_minor=-1),
    ],
)
def test_invalid_fee_schedules(kwargs):
    with pytest.raises(CalculationError):
        FeeSchedule(**kwargs)


# ---------------------------------------------------------------- interest
def test_one_day_exact_interest():
    assert accrued_interest([3_650_000], Decimal("0.10")) == 1_000


def test_thirty_days_interest():
    # 100000 * 0.04 / 365 * 30 = 328.767... -> 329
    assert accrued_interest([100_000] * 30, Decimal("0.04")) == 329


@pytest.mark.parametrize(
    ("balance", "expected"),
    [(1_825, 0), (5_475, 2), (9_125, 2)],  # exactly 0.5 -> 0, 1.5 -> 2, 2.5 -> 2 (half-even)
)
def test_interest_rounds_half_even(balance, expected):
    assert accrued_interest([balance], Decimal("0.10")) == expected


def test_interest_is_rounded_once_not_every_day():
    # Each day earns 0.1096 paise. Rounding daily would give 0; rounding once gives 3.
    assert accrued_interest([1_000] * 30, Decimal("0.04")) == 3


def test_full_leap_year_is_allowed_but_not_more():
    assert accrued_interest([0] * 366, Decimal("0.05")) == 0
    with pytest.raises(CalculationError):
        accrued_interest([0] * 367, Decimal("0.05"))


@pytest.mark.parametrize(
    ("balances", "rate"),
    [([], Decimal("0.04")), ([-1], Decimal("0.04")), ([100], Decimal("1.01")), ([100], 0.04)],
)
def test_invalid_interest_inputs(balances, rate):
    with pytest.raises(CalculationError):
        accrued_interest(balances, rate)


# ---------------------------------------------------------------- statements
def test_statement_summary():
    s = summarize_statement(10_000, [("credit", 5_000), ("debit", 2_000), ("debit", 500)], 12_500)
    assert (s.total_credits_minor, s.total_debits_minor, s.closing_minor) == (5_000, 2_500, 12_500)
    assert s.entry_count == 3
    assert s.matches_ledger is True


def test_statement_detects_ledger_mismatch():
    assert summarize_statement(0, [("credit", 100)], 99).matches_ledger is False


def test_empty_statement_keeps_opening_balance():
    s = summarize_statement(7_000, [])
    assert s.closing_minor == 7_000
    assert s.matches_ledger is None


@pytest.mark.parametrize("entry", [("credit", 0), ("debit", -5), ("refund", 100)])
def test_invalid_statement_entries(entry):
    with pytest.raises(CalculationError):
        summarize_statement(0, [entry])


# ---------------------------------------------------------------- reconciliation
def test_reconciliation_finds_every_kind_of_difference():
    ledger = [Record("A", 1_000), Record("B", 2_000), Record("C", 300)]
    provider = [Record("A", 1_000), Record("B", 2_100), Record("D", 50), Record("D", 50)]
    r = reconcile(ledger, provider)

    assert r.matched == ["A"]
    assert [(m.reference, m.difference_minor) for m in r.amount_mismatches] == [("B", 100)]
    assert r.missing_in_provider == ["C"]
    assert r.missing_in_ledger == ["D"]
    assert r.duplicate_references == ["D"]  # e.g. a duplicate provider event
    assert (r.ledger_total_minor, r.provider_total_minor, r.difference_minor) == (3_300, 3_200, -100)
    assert r.is_clean is False


def test_clean_reconciliation():
    records = [Record("X", 10), Record("Y", 20)]
    r = reconcile(records, list(records))
    assert r.is_clean is True
    assert r.difference_minor == 0


def test_reconciliation_rejects_negative_amounts():
    with pytest.raises(CalculationError):
        reconcile([Record("A", -1)], [])