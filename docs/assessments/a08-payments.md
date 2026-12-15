# A08: Payments, Webhooks, Background Jobs and Notifications

All money is simulated. Razorpay runs in **test mode only**: the server refuses to start with a key that does not begin with `rzp_test_`. Email goes only to the Ethereal sandbox, and SMS is simulated.

## What was built

| Part | What it does |
|---|---|
| Payment intents | `POST /api/v1/payment-intents` starts a wallet top-up (INR 1 to INR 1,00,000, paise as text). Needs an `Idempotency-Key`. Returns a Razorpay test checkout link. |
| Razorpay client | 5 s timeout, at most 3 attempts with backoff (200 ms, 400 ms). Retries only timeouts, network errors, 429 and 5xx. Validates every response. |
| Webhook | `POST /api/v1/webhooks/razorpay`. HMAC-SHA256 signature checked on the raw body in constant time. Event stored once (primary key = event id), queued, answered with 200. |
| Worker | `npm run worker -w backend`. Credits the wallet through the double-entry ledger, marks the intent `succeeded`, writes the audit log. |
| Notifications | Email (Ethereal) and simulated SMS after a top-up, using an outbox table. |
| Recovery | `npm run jobs:recover -w backend` lists stuck webhooks and failed notifications. `-- --retry` queues them again. |
| Refunds | `POST /api/v1/payment-intents/:id/refund`. Finance admin with a step-up token only. Ledger `refund` entry, intent `refunded`. |

## Flow

~~~
Customer  -> POST /payment-intents            -> intent "pending" + Razorpay payment link
Razorpay  -> POST /webhooks/razorpay          -> signature check -> webhook_events -> queue -> 200
Worker    -> one DB transaction               -> ledger (debit settlement, credit wallet),
                                                 intent "succeeded", audit, notification rows
          -> after COMMIT                     -> notification jobs -> Ethereal email / simulated SMS
Finance   -> POST /payment-intents/:id/refund -> ledger "refund" entry, intent "refunded"
~~~

## Key decisions

| Decision | Why |
|---|---|
| Razorpay instead of Stripe | Stripe accounts are invite-only in India. Razorpay test mode has the same building blocks: payment links, refunds, signed webhooks. |
| Provider call outside the DB transaction (top-up) | A slow provider must not hold row locks. The intent is saved first; if the provider fails it is marked `failed` and the client gets 502. |
| `reference_id` = our intent id | A retried request after a timeout finds the existing link instead of creating a second one. |
| Wallet credited only by a verified webhook | The browser can be faked; only Razorpay can produce a valid signature. |
| Three layers against double credit | `webhook_events` primary key, BullMQ `jobId` = event id, and a locked intent that must still be `pending` (plus a unique ledger idempotency key). |
| Amount and currency checked against the intent | A mismatch is never credited. It fails without retry (`UnrecoverableError`) for manual review. |
| Outbox for notifications | Rows are written in the same transaction as the credit, so a rolled-back credit never sends a "money added" message. |
| Refund inside one DB transaction | Wallet locked, balance checked, provider refund, ledger entry, then COMMIT. If the provider fails, nothing changes. Refunds are rare and admin-only, so holding the lock for a few seconds is acceptable. |
| Refund POST is never retried automatically | A timed-out refund may still have gone through. A retry first looks for an existing refund with our intent id in its notes. |
| Database guards | Triggers and checks block illegal status changes, a `succeeded` intent without a ledger entry, a `refunded` intent without refund details, and deletes. |

## Configuration (`.env`, never committed)

`RAZORPAY_KEY_ID` (must start with `rzp_test_`), `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `REDIS_URL`, `SMTP_HOST` (must be `smtp.ethereal.email`), `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`. Placeholders are in `.env.example`.

## Tests

`npm run test -w backend`: **142 passed** (11 files). Output: `a08-test-output.txt`.

| File | Covers |
|---|---|
| `razorpay.test.ts` | Basic auth, paise, retry with backoff, timeout, bounded attempts, no retry on 400, duplicate link reuse, response validation, live key refused, refund reuse, refund POST never retried |
| `payments-api.test.ts` | Top-up creation, idempotent replay, key reuse, provider down, validation, access rules, database guards |
| `webhooks.test.ts` | Bad or missing signature, duplicates, two workers at once, second event for the same payment, amount mismatch, expiry |
| `notifications.test.ts` | Outbox written with the credit, email content, simulated SMS, no double send, failure tracking, recovery |
| `refunds-api.test.ts` | Ledger refund, no double refund, money already spent, provider down, finance admin + step-up only, reason required, database guard |

The tests use a fake provider and fake senders, so they never call the internet.

## Limitations

- The full live flow (real Razorpay webhook reaching a local machine) needs a public tunnel and was not part of this assessment. The webhook path is covered by tests with correctly signed events.
- Partial payments (`payment_link.partially_paid`) are not supported.
- Refunds are full refunds only.