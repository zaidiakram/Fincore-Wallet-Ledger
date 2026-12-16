# A15: Financial Incident Simulation

Five incidents were reproduced against the real PostgreSQL test database. Each one has a timeline, root cause, corrective action and **proof of recovery**. All money is simulated.

## How to reproduce

~~~
npm run test -w backend -- incident        # INC-1, INC-2, INC-3 and proof of recovery
npm run test -w backend -- razorpay payments   # INC-4 provider latency
analytics-service\.venv\Scripts\python -m pytest analytics-service/tests/test_risk.py -q   # INC-5
npm run ledger:check -w backend            # whole-ledger balance check (exit code 1 if broken)
npm run jobs:recover -w backend            # stuck webhooks and failed notifications
~~~

Outputs: `a15-test-output.txt` (Node) and `a15-python-test-output.txt` (risk service).

## Signals used to detect incidents

| Signal | Where |
|---|---|
| Structured JSON logs with `requestId` | API and worker (`docker compose logs api worker`) |
| `job failed` log with `attemptsMade` and error | Worker |
| `webhook_events.last_error`, `attempts`, `processed_at IS NULL` | Database; listed by `npm run jobs:recover` |
| Ledger invariant | `npm run ledger:check` |
| Risk flags with reasons | Analytics `POST /v1/risk/assess` |
| Audit trail | `audit_log` table and `GET /api/v1/audit-events` |

---

## INC-1 Duplicate payment events

| Time (simulated) | Event |
|---|---|
| T+0 s | Customer pays INR 500. Razorpay sends `payment_link.paid`. |
| T+1 s | The provider gets no fast answer and sends the **same event 4 more times**. |
| T+2 s | **Three workers** pick up the event at the same moment. |
| T+3 s | Operator checks the wallet balance and the ledger. |

- **Risk**: the wallet is credited several times, money appears from nowhere.
- **Root cause (of the risk)**: webhooks are delivered "at least once", and workers run in parallel.
- **What happened**: all 5 deliveries returned 200, only **one** row was stored (primary key = event id), and of the three workers exactly **one** credited the wallet; the others saw a processed event (row lock `FOR UPDATE`). A second event id for the same payment was also refused (`already_credited`: the intent was no longer `pending`, and the ledger key `payment:<intent id>` is unique).
- **Proof**: balance is exactly INR 500; one `webhook_events` row; ledger balanced.
- **Regression tests**: `incident-simulation.test.ts` INC-1, `webhooks.test.ts`.

## INC-2 Provider amount does not match the payment intent

| Time (simulated) | Event |
|---|---|
| T+0 s | Intent for INR 500 is created. |
| T+5 min | The provider reports a payment of **INR 400** for that link. |
| T+5 min | Worker refuses it; the job fails **without retry**. |
| T+10 min | `npm run jobs:recover` lists the event with its reason. |

- **Risk**: crediting the wrong amount, or silently losing the payment.
- **Root cause**: provider data cannot be trusted blindly (partial capture, bug or tampering).
- **Corrective action**: the amount and currency are compared with the intent before any ledger entry. A mismatch raises `UnrecoverableError` (no pointless retries), stores `last_error`, and leaves the intent `pending` for a human to review with the provider.
- **Proof**: wallet balance 0, intent still `pending`, event visible in the recovery report with "does not match".
- **Regression tests**: `incident-simulation.test.ts` INC-2, `webhooks.test.ts`.
## INC-3 Unbalanced ledger attempt

| Time (simulated) | Event |
|---|---|
| T+0 s | A faulty code path writes a debit of INR 500 and a credit of INR 50 in one transaction. |
| T+0 s | PostgreSQL refuses it at COMMIT. |
| T+1 min | `npm run ledger:check` confirms the whole ledger is still balanced. |

- **Risk**: the books stop adding up; money is created or destroyed.
- **Root cause (simulated)**: a code bug, or someone writing SQL by hand.
- **Why it was contained**: a **deferred constraint trigger** checks that debits equal credits for every transaction at COMMIT, so the database itself refuses it whatever the application does. Ledger entries are also immutable (no update or delete).
- **Proof**: the transaction was rolled back, the wallet balance is unchanged, `checkLedger` returns `balanced: true` with no unbalanced transactions.
- **Regression tests**: `incident-simulation.test.ts` INC-3 and "Proof of recovery", `ledger-invariants.test.ts`, `ledger.test.ts`.

## INC-4 Provider latency

- **Scenario**: Razorpay stops answering.
- **Behaviour**: each call has a **5 s timeout** and at most **3 attempts** with backoff (200 ms, 400 ms). Only timeouts, network errors, 429 and 5xx are retried. The customer gets `502 PROVIDER_UNAVAILABLE` and the intent is marked `failed` with a reason, so nothing hangs and nothing is half-done. Refund calls are never retried automatically (a timed-out refund may have gone through); a retry first looks for the existing refund.
- **Proof**: `razorpay.test.ts` ("times out a provider that never answers...", "stops after 3 attempts"), `payments-api.test.ts` ("returns 502 and marks the intent failed..."), `refunds-api.test.ts` ("rolls back everything when the provider is down").

## INC-5 Suspicious activity alert

- **Scenario**: synthetic customers with bursts of transfers, round amounts and new beneficiaries.
- **Behaviour**: the analytics service scores each customer with explainable rules (velocity, unusual amount, new beneficiary, and others) and returns the reasons. Operations can review the flagged customers.
- **Important**: a risk score is **decision support, not proof of fraud**. No account is blocked automatically; a person decides.
- **Proof**: `analytics-service/tests/test_risk.py`, output in `a15-python-test-output.txt`.

## Capstone checklist

| Capstone item | Status |
|---|---|
| Concurrent transfers | Proven: `transfers-api.test.ts` concurrency tests (no overspend, no deadlock) |
| Duplicate payment webhooks | Proven: INC-1 |
| Reversal | Proven: `transfers-api.test.ts` reversal tests, refunds |
| Ledger stays balanced, retries never debit or credit twice | Proven: INC-1, INC-3, proof of recovery, idempotency tests |
| **Failed settlement** | **Not built**: there is no provider settlement flow yet (see A12 limitations) |

## Lessons and prevention

1. Rules that protect money live **in the database** (constraints, triggers, unique keys), not only in code.
2. Every external event is idempotent by design: unique event id, job id = event id, state checks under a row lock.
3. Unrecoverable data problems stop immediately and are visible (`last_error`, `jobs:recover`) instead of retrying forever.
4. `npm run ledger:check` is the first command after any money-related incident.