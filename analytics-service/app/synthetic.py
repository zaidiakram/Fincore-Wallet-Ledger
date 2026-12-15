"""Synthetic (fake) transactions for demos, tests and benchmarks. No real customer data.

50 normal customers + 5 customers with one injected suspicious pattern each.
The same seed always produces exactly the same data.
"""

import itertools
import random
from datetime import datetime, timedelta, timezone

from app.risk import Transaction

START = datetime(2026, 11, 1, tzinfo=timezone.utc)
SUSPICIOUS = ("cust_velocity", "cust_spike", "cust_newpayee", "cust_failures", "cust_mule")


def _normal_history(rng: random.Random, customer_id: str, days: int, ids) -> list[Transaction]:
    """Weekly deposit + 1-3 small transfers a day to the same 3 payees."""
    payees = [f"cp_{customer_id}_{i}" for i in range(3)]
    txs: list[Transaction] = []
    for day in range(days):
        base = START + timedelta(days=day)
        if day % 7 == 0:
            txs.append(Transaction(f"t{next(ids)}", customer_id, "deposit",
                                   rng.randint(500_000, 900_000), base + timedelta(hours=9)))
        for _ in range(rng.randint(1, 3)):
            when = base + timedelta(hours=rng.randint(10, 21), minutes=rng.randint(0, 59))
            txs.append(Transaction(f"t{next(ids)}", customer_id, "transfer_out",
                                   rng.randint(10_000, 150_000), when, counterparty_id=rng.choice(payees)))
    return txs


def generate(seed: int = 7, customers: int = 50, days: int = 30) -> list[Transaction]:
    rng = random.Random(seed)
    ids = itertools.count(1)
    txs: list[Transaction] = []

    for i in range(1, customers + 1):
        txs += _normal_history(rng, f"cust_{i:04d}", days, ids)
    for customer_id in SUSPICIOUS:
        txs += _normal_history(rng, customer_id, days, ids)

    def new_id() -> str:
        return f"t{next(ids)}"

    when = START + timedelta(days=days)  # just after the normal history

    # 1. High velocity: 8 small transfers one minute apart
    txs += [Transaction(new_id(), "cust_velocity", "transfer_out", 20_000, when + timedelta(minutes=m),
                        counterparty_id="cp_cust_velocity_0") for m in range(8)]
    # 2. Amount spike: a usual payee, but far above the normal amount
    txs.append(Transaction(new_id(), "cust_spike", "transfer_out", 3_000_000, when,
                           counterparty_id="cp_cust_spike_0"))
    # 3. Large transfer to a brand-new payee
    txs.append(Transaction(new_id(), "cust_newpayee", "transfer_out", 6_000_000, when,
                           counterparty_id="cp_never_seen"))
    # 4. Repeated failures (balance probing)
    txs += [Transaction(new_id(), "cust_failures", "transfer_out", 9_000_000, when + timedelta(minutes=5 * m),
                        status="failed", counterparty_id="cp_cust_failures_0") for m in range(4)]
    # 5. Money mule: receive INR 50,000, send INR 45,000 out within 15 minutes
    txs.append(Transaction(new_id(), "cust_mule", "transfer_in", 5_000_000, when,
                           counterparty_id="cp_unknown_sender"))
    txs += [Transaction(new_id(), "cust_mule", "transfer_out", 1_500_000, when + timedelta(minutes=5 * (m + 1)),
                        counterparty_id=f"cp_mule_out_{m}") for m in range(3)]

    rng.shuffle(txs)  # input order must not matter
    return txs