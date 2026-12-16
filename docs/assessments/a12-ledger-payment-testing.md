# A12: Ledger and Payment Testing

Every A12 scenario is proven by automated tests that run against a real PostgreSQL test database (no mocked database). Payment provider and email are faked, so tests never use the internet.

## How to run

~~~
npm run test -w backend                                   # 160 tests, Node API + database
analytics-service\.venv\Scripts\python -m pytest analytics-service -q   # Python Decimal calculations
npm run ledger:check -w backend                           # checks the whole ledger is balanced
~~~

## Scenario -> test

| A12 scenario | Proven by | What the test shows |
|---|---|---|
| Insufficient funds | `transfers-api.test.ts` "records a failed transfer when the balance is too low", "treats held funds as unavailable" | No money moves; the transfer is stored as `failed`; held funds count as unavailable |
| Duplicate requests | `transfers-api.test.ts` "replays the same response...", `payments-api.test.ts` "replays the same Idempotency-Key..." | Same `Idempotency-Key` returns the first result; money moves once |
| Concurrent transfers | `transfers-api.test.ts` "serializes concurrent transfers so money is never overspent", "executes concurrent retries with the same key exactly once", "handles transfers in both directions at the same time without deadlock" | Row locks in fixed order: no overspend, no double execution, no deadlock |
| Reversals | `transfers-api.test.ts` reversal tests, `refunds-api.test.ts` | Reversal and refund happen once only; refused if the money was already spent |
| Webhook replay | `webhooks.test.ts` "ignores a duplicate delivery...", "two workers on the same event at once credit only once", "a second event for the same payment does not credit again" | Wallet is credited exactly once |
| Rounding boundaries | `analytics-service/tests/test_calculations.py` | Decimal only, ROUND_HALF_UP fees, ROUND_HALF_EVEN interest, half-paisa boundaries |
| Provider failure | `payments-api.test.ts` "returns 502...", `refunds-api.test.ts` "rolls back everything when the provider is down" | Safe 502, nothing half-done |
| Ledger balance invariant | `ledger-invariants.test.ts`, `ledger.test.ts` | Debits equal credits in every currency and transaction; an unbalanced transaction is refused at COMMIT; ledger entries cannot be edited or deleted |

## Ledger invariant check

`backend/src/ledger-check.ts` sums every ledger entry by currency and by transaction. It is used by:
- the test `ledger-invariants.test.ts` (runs after the other suites have written transfers, refunds and reversals), and
- the command `npm run ledger:check -w backend`, which exits with code 1 if anything is unbalanced. This is the "proof of recovery" check for incidents.

## Results

- Node: **160 passed** (14 files). Output: `a12-test-output.txt`.
- Python: output in `a12-python-test-output.txt`.

## Limitations

- **Failed settlement is not tested**: the `settlements` table exists (A03), but a provider settlement and reconciliation flow has not been built yet. This also affects the capstone "failed settlement" demo.