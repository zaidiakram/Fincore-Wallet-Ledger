

import random
import time
from decimal import ROUND_HALF_UP, Decimal

from app.calculations import Record, accrued_interest, reconcile, summarize_statement, transfer_fee
from app.risk import assess
from app.synthetic import generate

random.seed(42)  # same data on every run


def timed(label, fn):
    start = time.perf_counter()
    result = fn()
    print(f"  {label:<48} {(time.perf_counter() - start) * 1000:8.1f} ms")
    return result


def correctness() -> None:
    print("Correctness 1: adding INR 0.10 one million times in a loop")
    # Note: Python 3.12+ sum() hides float error with compensated summation,
    # but a normal running total (total += x) still shows it.
    float_total = 0.0
    decimal_total = Decimal(0)
    for _ in range(1_000_000):
        float_total += 0.1
        decimal_total += Decimal("0.1")
    print(f"  float   -> {float_total!r}")
    print(f"  Decimal -> {decimal_total}")

    print("\nCorrectness 2: rounding INR 2.675 to paise (half-up)")
    print(f"  float   -> {round(2.675, 2)}   (2.675 is stored as 2.67499999...)")
    print(f"  Decimal -> {Decimal('2.675').quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)}")


def performance() -> None:
    print("\nPerformance")
    amounts = [random.randint(1, 10_000_000) for _ in range(100_000)]
    timed("100,000 transfer fee quotes", lambda: [transfer_fee(a) for a in amounts])

    balances = [[random.randint(0, 50_000_000)] * 365 for _ in range(1_000)]
    timed("interest for 1,000 accounts x 365 days", lambda: [accrued_interest(b, Decimal("0.04")) for b in balances])

    entries = [(random.choice(("credit", "debit")), random.randint(1, 100_000)) for _ in range(100_000)]
    timed("statement summary of 100,000 entries", lambda: summarize_statement(10**12, entries))

    ledger = [Record(f"pay_{i}", random.randint(1, 1_000_000)) for i in range(100_000)]
    provider = list(ledger)
    provider[10] = Record("pay_10", provider[10].amount_minor + 1)  # one amount mismatch
    provider.pop(20)  # one record missing at the provider
    provider.append(Record("pay_extra", 500))  # one record our ledger does not know
    result = timed("reconciliation of 100,000 vs 100,000 records", lambda: reconcile(ledger, provider))
    print(
        f"  -> mismatches={len(result.amount_mismatches)}, missing_in_provider={len(result.missing_in_provider)}, "
        f"missing_in_ledger={len(result.missing_in_ledger)}, clean={result.is_clean}"
    )
    
    synthetic = generate(customers=1_000)
    results = timed(f"risk assessment of {len(synthetic):,} synthetic transactions", lambda: assess(synthetic))
    print(f"  -> customers={len(results)}, flagged={sum(1 for c in results if c.score > 0)}")


if __name__ == "__main__":
    correctness()
    performance()