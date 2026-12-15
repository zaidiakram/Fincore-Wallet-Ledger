# A07 - Transfer Consistency Engine

## What is built
| Requirement | Implementation |
|---|---|
| Atomic double-entry transfers | One DB transaction: idempotency claim, validation, wallet locks, balance check, ledger posting (debit sender, credit recipient), transfer record, audit entry, stored response. All or nothing. |
| Balance checks | Uses the **available** balance (posted minus active holds). A low balance records a `failed` transfer and returns 422 `INSUFFICIENT_FUNDS`. The A03 database rule (wallet never negative) is a second guard. |
| Idempotency keys | `Idempotency-Key` header is required. The first response is stored in `idempotency_keys` (primary key user + key) and replayed for retries with header `Idempotent-Replayed: true`. The same key with a different body returns 422 `IDEMPOTENCY_KEY_REUSED`. |
| Transaction state transitions | `completed` or `failed` at creation; only `completed -> reversed` is allowed later. Enforced by a database trigger. Rows cannot be deleted. |
| Safe concurrent requests | Pessimistic row locks (`SELECT ... FOR UPDATE`) on both wallets, always in sorted id order. |
| Transaction confirmation (A04) | `POST /transfers` requires a step-up token from `POST /auth/reauth` (`X-Step-Up-Token`). |
| Reversal | Finance admin only, with step-up. Posts a NEW ledger transaction linked to the original; the original is never edited. Refused if the recipient no longer has the funds. |

## Concurrency decision: pessimistic locking
**Chosen:** lock both wallet rows before reading the balance.
- A wallet can receive many requests at once (a double-clicked button, a busy merchant wallet). With locks, requests wait their turn and each one sees the correct balance.
- **Deadlocks are prevented** by always locking in the same order (sorted ids), so A->B and B->A cannot wait on each other.
- **Concurrent retries with the same key:** the `idempotency_keys` primary key makes the second INSERT wait until the first transaction commits; it then reads the stored response, so the money moves once.

**Not chosen: optimistic concurrency** (version column + retry on conflict). It avoids waiting but pushes retries to the client, and under contention many requests fail. For money movement, predictable serialization is simpler and safer.

**Why no `pending` state:** the transfer completes inside one DB transaction, so it is never half-done. Pending states belong to external payments (A08).

## API (base `/api/v1`)
| Method | Path | Who | Headers |
|---|---|---|---|
| POST | /transfers | customer | Authorization, X-Step-Up-Token, Idempotency-Key |
| GET | /transfers/:transferId | sender customer, staff | Authorization |
| POST | /transfers/:transferId/reverse | finance_admin | Authorization, X-Step-Up-Token |

Request body: `{ "fromWalletId", "beneficiaryId", "amount": "5000", "description"? }`
Amount is a string in paise, max 1,000,000,000 (INR 1 crore). Money can only be sent to a saved, active beneficiary.

## Error codes
| HTTP | Code |
|---|---|
| 400 | VALIDATION_ERROR, IDEMPOTENCY_KEY_REQUIRED |
| 403 | FORBIDDEN, STEP_UP_REQUIRED |
| 404 | NOT_FOUND (wallet, beneficiary or transfer is not yours) |
| 409 | INVALID_STATE (e.g. reversing twice) |
| 422 | INSUFFICIENT_FUNDS, IDEMPOTENCY_KEY_REUSED, CURRENCY_MISMATCH, ACCOUNT_INACTIVE, REVERSAL_INSUFFICIENT_FUNDS |

## Bug found by tests
Zod 4 runs every check even after an earlier one fails, so the amount-limit check called `BigInt("abc")` and crashed (HTTP 500). Fixed by guarding the limit check; invalid amounts now return 400.

## Tests (89 passing in total, 17 for A07)
`backend/test/transfers-api.test.ts`:
- 5 concurrent transfers of 300 from 1000: exactly 3 succeed, 2 fail, final balance 100
- 5 concurrent retries with the same key: one transfer, balance debited once
- Transfers A->B and B->A at the same time: no deadlock, totals preserved
- Replay, key reuse, failed-result replay, step-up required, reversal only once, DB rejects invalid state changes

Output: `docs/assessments/a07-test-output.txt`

## Known limitations
- No fees yet (fee calculation is A05, Python service).
- Idempotency records are kept forever; a cleanup job (e.g. after 24h) is planned with BullMQ.
- A retry after the 5-minute step-up token expires needs a new step-up before the replay is returned.