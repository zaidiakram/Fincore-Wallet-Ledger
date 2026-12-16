# A02: Financial REST APIs

Account, wallet, beneficiary, transfer, payment intent, refund, reversal, dispute and statement APIs. All money is simulated (test mode).

## Conventions (every endpoint)

| Rule | How |
|---|---|
| Versioning | All routes under `/api/v1` |
| Success body | `{ "data": ..., "requestId": "..." }` |
| Error body | `{ "error": { "code", "message", "details?" }, "requestId": "..." }`. No stack traces, SQL or secrets. |
| Validation | Every body, path and query value is checked with Zod. Invalid input returns `400 VALIDATION_ERROR`. |
| Money | Whole paise as a string, e.g. `"50000"` = INR 500.00. Never floating point. |
| Login | `Authorization: Bearer <access token>` |
| Sensitive actions | Also `X-Step-Up-Token` (password re-entered within 5 minutes) |
| Retried requests | `Idempotency-Key` on transfers and top-ups. Same key + same body replays the first result. |
| Other customers' data | Returns `404`, so a customer cannot tell whether it exists |
| Lists | Newest first, `limit` + `cursor` pagination |

## Endpoints

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/customers/:customerId` | Owner, staff | Customer profile |
| GET | `/customers/:customerId/wallets` | Owner, staff | Wallets with balances from the ledger |
| POST | `/customers/:customerId/wallets` | Owner | One wallet per currency |
| GET | `/wallets/:walletId` | Owner, staff | Wallet with posted and available balance |
| GET | `/wallets/:walletId/transactions` | Owner, staff | History, filter by type, cursor pagination |
| GET | `/wallets/:walletId/statement?from=&to=` | Owner, staff | Opening, running and closing balance for a date range |
| GET | `/customers/:customerId/beneficiaries` | Owner, staff | Saved recipients |
| POST | `/customers/:customerId/beneficiaries` | Owner | Add by account number |
| DELETE | `/customers/:customerId/beneficiaries/:beneficiaryId` | Owner | Soft remove |
| POST | `/transfers` | Customer + step-up + `Idempotency-Key` | Wallet to beneficiary, atomic |
| GET | `/transfers/:transferId` | Sender, staff | |
| POST | `/transfers/:transferId/reverse` | Finance admin + step-up | Ledger reversal, once only |
| POST | `/payment-intents` | Customer + `Idempotency-Key` | Wallet top-up via Razorpay test mode |
| GET | `/payment-intents/:paymentIntentId` | Owner, staff | |
| POST | `/payment-intents/:paymentIntentId/refund` | Finance admin + step-up | Ledger refund, once only |
| POST | `/disputes` | Customer | Dispute a transaction on their own wallet |
| GET | `/disputes` | Customer (own), staff (all) | Filter by status, cursor pagination |
| GET | `/disputes/:disputeId` | Owner, staff | |
| POST | `/disputes/:disputeId/resolve` | Support agent, finance admin | `resolved` or `rejected` with a note |

Details of transfers and reversals: `a07-transfer-engine.md`. Payments, webhooks and refunds: `a08-payments.md`. Login and roles: `a04-auth.md`.
## Disputes

- A customer can dispute only a ledger transaction that has an entry on **their own** wallet.
- Only **one open** dispute per transaction (partial unique index). After it is closed, a new one may be opened.
- States: `open` -> `resolved` or `rejected`. A database trigger blocks every other change, and a closed dispute must have a note, who closed it and when.
- **A dispute never moves money.** If the customer is right, a finance admin uses the existing refund or reversal API, which already has step-up, balance checks and tests. This keeps a single, tested way to move money.
- Opening and closing are written to the audit log.

## Statements

~~~
GET /api/v1/wallets/{walletId}/statement?from=2026-12-01&to=2026-12-31
~~~

- **Opening balance**: everything before the start of `from`. **Closing balance** = opening + credits - debits.
- Every entry has `balanceAfter` (running balance).
- Days are **Indian days** (`Asia/Kolkata`), because wallets are in INR. `to` is inclusive.
- The opening balance and the entries are read in **one snapshot** (`REPEATABLE READ`), so they always add up even while new payments arrive.
- Limits: at most 366 days and 2,000 entries per statement (`422 STATEMENT_TOO_LARGE` asks for a shorter period).

## Main error codes

| Code | HTTP | When |
|---|---|---|
| `VALIDATION_ERROR` | 400 | Invalid body, path or query |
| `UNAUTHORIZED` / step-up missing | 401 / 403 | No or expired login, missing step-up token |
| `FORBIDDEN` | 403 | Wrong role for the action |
| `NOT_FOUND` | 404 | Unknown id, or it belongs to another customer |
| `INVALID_STATE`, `DISPUTE_ALREADY_OPEN` | 409 | Action not allowed in the current state |
| `INSUFFICIENT_FUNDS`, `IDEMPOTENCY_KEY_REUSED`, `STATEMENT_TOO_LARGE` | 422 | Business rule refused the request |
| `PROVIDER_UNAVAILABLE` | 502 | Payment provider failed; nothing was changed |

## Setup and run

See the main `README.md` (Docker for PostgreSQL and Redis, `.env`, migrations, seed). Then:

~~~
npm run migrate:up -w backend
npm run dev -w backend
~~~

## Tests

`npm run test -w backend`: **158 passed** (13 files). Output: `a02-test-output.txt`.

| File | Covers |
|---|---|
| `accounts-api.test.ts` | Profiles, wallets, balances, history, beneficiaries, access rules |
| `transfers-api.test.ts` | Transfers, idempotency, concurrency, reversal |
| `payments-api.test.ts`, `refunds-api.test.ts` | Top-ups and refunds |
| `disputes-api.test.ts` | Opening, one open per transaction, listing with cursor, resolving, no money moved, database guards |
| `statements-api.test.ts` | Running balance, opening and closing balance, access, date validation |