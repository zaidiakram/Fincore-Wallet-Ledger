# A03 - Double-entry Ledger Database

## What is built
One migration: `backend/migrations/1765720000000_initial-ledger-schema.sql`

Tables: customers, ledger_accounts, ledger_transactions, ledger_entries,
holds, settlements, audit_log.
Views: account_balances, account_available_balances.

## Rules enforced by the database
| Rule | How |
|---|---|
| Debits = credits in every transaction | Deferred constraint trigger (checked at COMMIT) |
| At least 2 entries per transaction | Deferred constraint trigger |
| Ledger entries and transactions cannot be changed or deleted | BEFORE UPDATE/DELETE/TRUNCATE triggers |
| No entries added to an already committed transaction | BEFORE INSERT trigger |
| Entry currency must match account currency | Composite foreign key (account_id, currency) |
| Exact money, no rounding errors | BIGINT in paise + CHECK (amount > 0) |
| Customer wallets never go negative | Deferred trigger (allow_negative = false) |
| No duplicate postings | UNIQUE idempotency_key |
| Only one reversal per transaction | UNIQUE reverses_transaction_id |
| Holds and settlements change state only once | BEFORE UPDATE triggers |
| No duplicate provider settlement events | UNIQUE (provider, provider_settlement_id) |
| Settlement net = gross - fee | CHECK constraint |
| Audit log is append-only | BEFORE UPDATE/DELETE/TRUNCATE triggers |

## Concurrency
These database rules are the last line of defence. Two transfers running at the
same moment cannot see each other's uncommitted entries, so the transfer engine
(A07) will lock account rows with SELECT ... FOR UPDATE before posting.

## Run
    npm run infra:up
    npm run migrate:up -w backend
    npm run migrate:test -w backend
    npm run test -w backend

Rollback check:

    npm run migrate:down -w backend
    npm run migrate:up -w backend

## Tests (26 passing)
`backend/test/ledger.test.ts` covers success paths, invalid input, boundaries
(max BIGINT), failure paths (overdraft), immutability, duplicates, holds,
settlements and audit log. Output: `docs/assessments/a03-test-output.txt`

## Known limitations
- Balances are calculated from entries (no cached balance column yet).
- Separate database roles (read-only for analytics) are added later (A04/A14).