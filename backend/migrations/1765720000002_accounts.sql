-- Up Migration

-- Human-friendly account number for customer wallets (e.g. FC0123456789)
ALTER TABLE ledger_accounts
  ADD COLUMN account_number text UNIQUE CHECK (account_number ~ '^FC[0-9]{10}$');

-- One wallet per currency per customer
CREATE UNIQUE INDEX ledger_accounts_customer_currency_uq
  ON ledger_accounts (customer_id, currency) WHERE customer_id IS NOT NULL;

-- Saved payees. Removed beneficiaries are kept for the audit trail.
CREATE TABLE beneficiaries (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id             uuid NOT NULL REFERENCES customers (id),
  beneficiary_account_id  uuid NOT NULL REFERENCES ledger_accounts (id),
  nickname                text NOT NULL CHECK (length(trim(nickname)) BETWEEN 1 AND 80),
  status                  text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  created_at              timestamptz NOT NULL DEFAULT now(),
  removed_at              timestamptz,
  CONSTRAINT beneficiaries_removed_chk CHECK ((status = 'removed') = (removed_at IS NOT NULL))
);
-- The same payee cannot be active twice for one customer (can be re-added after removal)
CREATE UNIQUE INDEX beneficiaries_active_uq
  ON beneficiaries (customer_id, beneficiary_account_id) WHERE status = 'active';
CREATE INDEX beneficiaries_customer_idx ON beneficiaries (customer_id, created_at);

-- Down Migration
DROP TABLE IF EXISTS beneficiaries;
DROP INDEX IF EXISTS ledger_accounts_customer_currency_uq;
ALTER TABLE ledger_accounts DROP COLUMN IF EXISTS account_number;