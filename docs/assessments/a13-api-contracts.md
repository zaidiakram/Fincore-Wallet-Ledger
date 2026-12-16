# A13: Financial API Contracts

## Where the contract lives

| Artifact | Location |
|---|---|
| OpenAPI 3.1 contract (source of truth) | `backend/openapi.yaml` |
| Swagger UI (try the API in a browser) | http://localhost:4000/api/docs |
| Machine-readable contract | http://localhost:4000/api/openapi.json |
| Postman collection (generated from the contract) | `docs/api/fincore.postman_collection.json` |
| Contract test | `backend/test/openapi.test.ts` |

The contract test fails if a route the API serves is missing from the spec, if an operation documents no error response, or if a `$ref` points nowhere. So the documentation cannot silently drift from the code.

Regenerate the Postman collection after changing the spec:

~~~
npx --yes -p openapi-to-postmanv2 openapi2postmanv2 -s backend/openapi.yaml -o docs/api/fincore.postman_collection.json -p -O folderStrategy=Tags
~~~

## Transaction lifecycle

| Object | States | Who moves it |
|---|---|---|
| Transfer | `completed` -> `reversed`; or `failed` (stored, nothing moved) | Customer creates; finance admin reverses |
| Payment intent (top-up) | `pending` -> `succeeded` -> `refunded`; or `pending` -> `failed` / `expired` | Customer creates; the signed webhook credits; finance admin refunds |
| Dispute | `open` -> `resolved` or `rejected` | Customer opens; support agent or finance admin closes |

Every allowed change is enforced by a **database trigger**; any other change is refused even from direct SQL. Ledger entries, payment intents and disputes cannot be deleted.

## Ledger semantics

- **Double entry**: every ledger transaction has entries whose debits equal credits in each currency. A deferred constraint checks this at COMMIT.
- **Immutable**: entries are never updated or deleted. Mistakes are corrected with a new `reversal` or `refund` transaction that points back to the original.
- **Wallet balance** (a liability to the customer) = credits - debits. **Available balance** = posted balance - active holds.
- **Money flows**: top-up = debit settlement, credit wallet. Transfer = debit sender wallet, credit recipient wallet. Refund = debit wallet, credit settlement.
- **Precision**: whole paise in `BIGINT`, sent as strings. Python calculations use `Decimal`, never floats.
- Check the whole ledger at any time: `npm run ledger:check -w backend`.

## Idempotency

- `POST /transfers` and `POST /payment-intents` require `Idempotency-Key` (8-255 of `A-Z a-z 0-9 - _`).
- Same key + same body: the first result is returned again (top-ups add the header `Idempotent-Replayed: true`); money moves once.
- Same key + different body: `422 IDEMPOTENCY_KEY_REUSED`.
- Webhooks are idempotent by event id; reversals and refunds by a unique ledger key (`reversal:<id>`, `refund:<id>`).

## Error codes

All errors use `{ "error": { "code", "message", "details?" }, "requestId" }`. No stack traces, SQL or secrets.

| HTTP | Codes |
|---|---|
| 400 | `VALIDATION_ERROR`, `INVALID_JSON`, `IDEMPOTENCY_KEY_REQUIRED` |
| 401 | `UNAUTHORIZED`, `INVALID_SIGNATURE` (webhook) |
| 403 | `FORBIDDEN` (role), missing step-up token |
| 404 | `NOT_FOUND` (also for another customer's records) |
| 409 | `INVALID_STATE`, `DISPUTE_ALREADY_OPEN`, duplicates |
| 413 | `PAYLOAD_TOO_LARGE` (body over 100 KB) |
| 422 | `INSUFFICIENT_FUNDS`, `IDEMPOTENCY_KEY_REUSED`, `REFUND_INSUFFICIENT_FUNDS`, `STATEMENT_TOO_LARGE` |
| 502 | `PROVIDER_UNAVAILABLE` (nothing was changed) |
| 503 | `PAYMENTS_DISABLED`, `NOT_READY` |
## Webhook signatures

`POST /api/v1/webhooks/razorpay` accepts an event only if

~~~
X-Razorpay-Signature == hex( HMAC-SHA256( raw request body bytes, RAZORPAY_WEBHOOK_SECRET ) )
~~~

- The **raw** body is used (the route runs before the JSON parser), and the comparison is constant-time.
- `X-Razorpay-Event-Id` is required; the event is stored once per id, queued, and answered with 200 at once. A repeat is a no-op.
- The wallet is credited by the worker, only if the paid amount and currency match the payment intent.
- To sign a test event yourself (Node): `node -e "console.log(require('crypto').createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET).update(require('fs').readFileSync('event.json')).digest('hex'))"`

## Pagination

| Endpoint | Cursor | Next page |
|---|---|---|
| `GET /wallets/{id}/transactions` | `before` = id of the oldest entry you have | pass the last entry's id |
| `GET /disputes` | `cursor` = dispute id | `data.nextCursor` (null when there are no more) |
| `GET /audit-events` | cursor from the response | as returned |

All lists are newest first; `limit` is 1-100 (default 20). Keyset pagination: no skipped or repeated rows when new data arrives.

## Statement exports

`GET /wallets/{id}/statement?from=YYYY-MM-DD&to=YYYY-MM-DD[&format=csv]`

- JSON (default): opening balance, each entry with `balanceAfter`, totals, closing balance.
- CSV (`format=csv`): file download, amounts in INR (`123.45`), UTF-8 with BOM so Excel opens it correctly, opening and closing rows.
- **CSV injection protection**: a cell starting with `=`, `+`, `-` or `@` is prefixed with `'` so a spreadsheet never runs it as a formula (tested with `=HYPERLINK(...)`).
- Days are Indian days (`Asia/Kolkata`); one database snapshot; at most 366 days and 2,000 entries.

## Test-mode setup

| Part | Test mode |
|---|---|
| Payments | Razorpay **test** keys only; a key not starting with `rzp_test_` stops the server from starting |
| Email | Ethereal sandbox only; any other SMTP host stops the server from starting |
| SMS | Simulated: logged and stored as `provider: simulated`, never sent |
| MFA | Simulated: outside production the login response includes `devCode` |
| Demo users | `npm run seed -w backend` creates one user per role (local only) |
| Data | Synthetic only. Every money response carries `testMode: true` |

Quick start in Postman: import the collection, set `baseUrl` to `http://localhost:4000/api/v1`, call `/auth/login` then `/auth/mfa/verify` with the `devCode`, and put the `accessToken` in the collection's Bearer auth.

## Tests

`npm run test -w backend`: **173 passed** (17 files), including `openapi.test.ts` (contract) and the CSV export tests in `statements-api.test.ts`. Output: `a13-test-output.txt`.