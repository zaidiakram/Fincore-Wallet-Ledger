import re
from datetime import datetime, timedelta, timezone

import pytest

from app.calculations import CalculationError
from app.risk import (
    DEFAULT_RULES as R,
    Transaction,
    amount_spike,
    assess,
    high_velocity,
    level_for,
    new_counterparty_large,
    operations_report,
    rapid_pass_through,
    repeated_failures,
)
from app.synthetic import generate 

T0 = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)


def tx(i, type_, amount, minute=0, status="completed", cp=None, customer="c1"):
    return Transaction(f"t{i}", customer, type_, amount, T0 + timedelta(minutes=minute), status, cp)


def outs(minutes, amount=10_000, status="completed"):
    return [tx(i, "transfer_out", amount, m, status, "p") for i, m in enumerate(minutes)]


# ---------------------------------------------------------------- velocity
def test_velocity_allows_exactly_the_limit():
    assert high_velocity(outs(range(5)), R) is None


def test_velocity_flags_one_more_than_the_limit():
    flag = high_velocity(outs(range(6)), R)
    assert flag.code == "HIGH_VELOCITY"
    assert len(flag.transaction_ids) == 6


def test_velocity_ignores_transfers_spread_over_time():
    assert high_velocity(outs([0, 3, 6, 9, 12, 15]), R) is None


# ---------------------------------------------------------------- amount spike
def history(n):
    return [tx(i, "transfer_out", 100_000, i, cp="p") for i in range(n)]


def test_spike_at_the_threshold_is_flagged():
    flag = amount_spike(history(5) + [tx(99, "transfer_out", 1_000_000, 60, cp="p")], R)
    assert flag.code == "AMOUNT_SPIKE"
    assert flag.transaction_ids == ("t99",)


def test_spike_just_below_the_threshold_is_not_flagged():
    assert amount_spike(history(5) + [tx(99, "transfer_out", 999_999, 60, cp="p")], R) is None


def test_spike_needs_enough_history():
    assert amount_spike(history(4) + [tx(99, "transfer_out", 9_000_000, 60, cp="p")], R) is None


# ---------------------------------------------------------------- new counterparty
def test_large_transfer_to_new_counterparty():
    assert new_counterparty_large([tx(1, "transfer_out", 5_000_000, cp="new")], R).code == "NEW_COUNTERPARTY_LARGE"
    assert new_counterparty_large([tx(1, "transfer_out", 4_999_999, cp="new")], R) is None


def test_known_counterparty_is_not_flagged():
    known = [tx(1, "transfer_in", 100, 0, cp="friend"), tx(2, "transfer_out", 5_000_000, 5, cp="friend")]
    assert new_counterparty_large(known, R) is None


# ---------------------------------------------------------------- failures
def test_failures_threshold():
    assert repeated_failures(outs([0, 10], status="failed"), R) is None
    assert repeated_failures(outs([0, 10, 20], status="failed"), R).code == "REPEATED_FAILURES"


def test_failures_spread_over_hours_are_not_flagged():
    assert repeated_failures(outs([0, 61, 122], status="failed"), R) is None


# ---------------------------------------------------------------- pass-through
def test_pass_through_at_80_percent_is_flagged():
    txs = [tx(1, "transfer_in", 1_000_000, 0), tx(2, "transfer_out", 800_000, 10, cp="x")]
    assert rapid_pass_through(txs, R).code == "RAPID_PASS_THROUGH"


def test_pass_through_below_80_percent_or_too_slow_is_not_flagged():
    below = [tx(1, "transfer_in", 1_000_000, 0), tx(2, "transfer_out", 799_999, 10, cp="x")]
    slow = [tx(1, "transfer_in", 1_000_000, 0), tx(2, "transfer_out", 900_000, 31, cp="x")]
    assert rapid_pass_through(below, R) is None
    assert rapid_pass_through(slow, R) is None


def test_small_incoming_amounts_are_ignored():
    txs = [tx(1, "transfer_in", 999_999, 0), tx(2, "transfer_out", 999_999, 1, cp="x")]
    assert rapid_pass_through(txs, R) is None


# ---------------------------------------------------------------- scoring
@pytest.mark.parametrize(("score", "level"), [(0, "low"), (19, "low"), (20, "medium"), (49, "medium"), (50, "high"), (100, "high")])
def test_level_boundaries(score, level):
    assert level_for(score) == level


@pytest.mark.parametrize(
    "bad",
    [
        Transaction("t1", "c1", "deposit", 0, T0),  # zero amount
        Transaction("t1", "c1", "deposit", 100, datetime(2026, 12, 1, 10, 0)),  # no timezone
    ],
)
def test_invalid_transactions_are_rejected(bad):
    with pytest.raises(CalculationError):
        assess([bad])


# ---------------------------------------------------------------- synthetic data
EXPECTED = {
    "cust_velocity": {"HIGH_VELOCITY"},
    "cust_spike": {"AMOUNT_SPIKE"},
    "cust_newpayee": {"NEW_COUNTERPARTY_LARGE", "AMOUNT_SPIKE"},
    "cust_failures": {"REPEATED_FAILURES"},
    "cust_mule": {"RAPID_PASS_THROUGH", "AMOUNT_SPIKE"},
}


def test_injected_patterns_are_detected_and_normal_customers_are_not_flagged():
    results = {c.customer_id: c for c in assess(generate())}
    for customer_id, codes in EXPECTED.items():
        assert {f.code for f in results[customer_id].flags} == codes, customer_id

    normal = [c for cid, c in results.items() if cid not in EXPECTED]
    assert len(normal) == 50
    assert all(c.score == 0 for c in normal)  # no false positives
    assert results["cust_mule"].level == "high"


def test_synthetic_data_is_deterministic_and_order_does_not_matter():
    data = generate()
    assert data == generate()
    assert assess(data) == assess(list(reversed(data)))


def test_operations_report():
    data = generate()
    report = operations_report(data)
    assert report.transaction_count == len(data)
    assert report.customers_by_level == {"low": 51, "medium": 3, "high": 1}
    assert report.flags_by_code["AMOUNT_SPIKE"] == 3
    assert report.top_customers[0].customer_id == "cust_mule"
    assert re.fullmatch(r"\d+\.\d{2}", report.failed_transfer_rate_percent)