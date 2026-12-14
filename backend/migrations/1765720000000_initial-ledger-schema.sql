-- Up Migration

-- =========================================================
-- 1. Customers and ledger accounts
-- =========================================================
CREATE TABLE customers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name   text NOT NULL CHECK (length(trim(full_name)) BETWEEN 1 AND 200),
  email       text NOT NULL,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX customers_email_lower_uq ON customers (lower(email));

CREATE TABLE ledger_accounts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id     uuid REFERENCES customers (id) ON DELETE RESTRICT,
  code            text UNIQUE,
  name            text NOT NULL,
  type            text NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
  normal_balance  text GENERATED ALWAYS AS (
                    CASE WHEN type IN ('asset', 'expense') THEN 'debit' ELSE 'credit' END
                  ) STORED,
  currency        text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  allow_negative  boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'closed')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ledger_accounts_owner_chk CHECK (customer_id IS NOT NULL OR code IS NOT NULL),
  CONSTRAINT ledger_accounts_id_currency_uq UNIQUE (id, currency)
);
CREATE INDEX ledger_accounts_customer_idx ON ledger_accounts (customer_id);

-- System accounts used by postings
INSERT INTO ledger_accounts (code, name, type, currency, allow_negative) VALUES
  ('SYS_SETTLEMENT_INR',  'Payment provider settlement (INR)', 'asset',     'INR', true),
  ('SYS_FEE_REVENUE_INR', 'Fee revenue (INR)',                 'revenue',   'INR', false),
  ('SYS_SUSPENSE_INR',    'Suspense / unreconciled (INR)',     'liability', 'INR', true);

-- =========================================================
-- 2. Ledger transactions and entries
-- =========================================================
CREATE FUNCTION prevent_modification() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = '42501';
END $$;

CREATE TABLE ledger_transactions (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type                     text NOT NULL CHECK (type IN (
                             'deposit', 'withdrawal', 'transfer', 'fee',
                             'refund', 'reversal', 'settlement', 'adjustment')),
  idempotency_key          text UNIQUE CHECK (
                             idempotency_key IS NULL OR length(idempotency_key) BETWEEN 8 AND 255),
  reverses_transaction_id  uuid UNIQUE REFERENCES ledger_transactions (id),
  description              text,
  created_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ledger_tx_reversal_chk CHECK ((type = 'reversal') = (reverses_transaction_id IS NOT NULL))
);
CREATE INDEX ledger_transactions_created_idx ON ledger_transactions (created_at);

CREATE TABLE ledger_entries (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transaction_id  uuid NOT NULL REFERENCES ledger_transactions (id),
  account_id      uuid NOT NULL,
  currency        text NOT NULL,
  direction       text NOT NULL CHECK (direction IN ('debit', 'credit')),
  amount          bigint NOT NULL CHECK (amount > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ledger_entries_account_currency_fk
    FOREIGN KEY (account_id, currency) REFERENCES ledger_accounts (id, currency)
);
CREATE INDEX ledger_entries_tx_idx ON ledger_entries (transaction_id);
CREATE INDEX ledger_entries_account_created_idx ON ledger_entries (account_id, created_at);

-- Timestamps are set by the database, not the client
CREATE FUNCTION ledger_transactions_before_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.created_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER trg_ledger_tx_before_insert
  BEFORE INSERT ON ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION ledger_transactions_before_insert();

-- Entries can only be added in the same DB transaction that created the ledger transaction
CREATE FUNCTION ledger_entries_before_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_tx_created timestamptz;
BEGIN
  NEW.created_at := now();
  SELECT created_at INTO v_tx_created FROM ledger_transactions WHERE id = NEW.transaction_id;
  IF v_tx_created IS DISTINCT FROM now() THEN
    RAISE EXCEPTION 'Entries can only be added in the database transaction that created ledger transaction %',
      NEW.transaction_id USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_ledger_entries_before_insert
  BEFORE INSERT ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION ledger_entries_before_insert();

-- Posted balance per account
CREATE VIEW account_balances AS
SELECT a.id AS account_id,
       a.currency,
       COALESCE(SUM(CASE WHEN e.direction = a.normal_balance THEN e.amount ELSE -e.amount END), 0)::bigint
         AS posted_balance
FROM ledger_accounts a
LEFT JOIN ledger_entries e ON e.account_id = a.id
GROUP BY a.id, a.currency;

-- Checked at COMMIT: >= 2 entries and debits = credits
CREATE FUNCTION ledger_assert_transaction_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_tx uuid;
  v_count int;
  v_unbalanced int;
BEGIN
  IF TG_TABLE_NAME = 'ledger_transactions' THEN
    v_tx := NEW.id;
  ELSE
    v_tx := NEW.transaction_id;
  END IF;

  SELECT count(*) INTO v_count FROM ledger_entries WHERE transaction_id = v_tx;
  IF v_count < 2 THEN
    RAISE EXCEPTION 'Ledger transaction % must have at least 2 entries', v_tx USING ERRCODE = '23514';
  END IF;

  SELECT count(*) INTO v_unbalanced FROM (
    SELECT currency
    FROM ledger_entries
    WHERE transaction_id = v_tx
    GROUP BY currency
    HAVING SUM(CASE WHEN direction = 'debit'  THEN amount ELSE 0 END)
        <> SUM(CASE WHEN direction = 'credit' THEN amount ELSE 0 END)
  ) s;
  IF v_unbalanced > 0 THEN
    RAISE EXCEPTION 'Ledger transaction % is not balanced', v_tx USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER trg_ledger_tx_balanced
  AFTER INSERT ON ledger_transactions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_assert_transaction_balanced();

CREATE CONSTRAINT TRIGGER trg_ledger_entries_balanced
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_assert_transaction_balanced();

-- Checked at COMMIT: accounts with allow_negative = false stay >= 0
CREATE FUNCTION ledger_assert_non_negative() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_allow boolean;
  v_balance bigint;
BEGIN
  SELECT allow_negative INTO v_allow FROM ledger_accounts WHERE id = NEW.account_id;
  IF v_allow THEN
    RETURN NULL;
  END IF;
  SELECT posted_balance INTO v_balance FROM account_balances WHERE account_id = NEW.account_id;
  IF v_balance < 0 THEN
    RAISE EXCEPTION 'Account % balance would become negative', NEW.account_id USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER trg_ledger_entries_non_negative
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_assert_non_negative();

-- Immutability
CREATE TRIGGER trg_ledger_tx_immutable
  BEFORE UPDATE OR DELETE ON ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION prevent_modification();
CREATE TRIGGER trg_ledger_tx_no_truncate
  BEFORE TRUNCATE ON ledger_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_modification();
CREATE TRIGGER trg_ledger_entries_immutable
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION prevent_modification();
CREATE TRIGGER trg_ledger_entries_no_truncate
  BEFORE TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_modification();

-- =========================================================
-- 3. Holds (reserved funds)
-- =========================================================
CREATE TABLE holds (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id             uuid NOT NULL,
  currency               text NOT NULL,
  amount                 bigint NOT NULL CHECK (amount > 0),
  status                 text NOT NULL DEFAULT 'active'
                           CHECK (status IN ('active', 'released', 'captured', 'expired')),
  reason                 text NOT NULL,
  reference              text,
  ledger_transaction_id  uuid REFERENCES ledger_transactions (id),
  expires_at             timestamptz,
  resolved_at            timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT holds_account_currency_fk
    FOREIGN KEY (account_id, currency) REFERENCES ledger_accounts (id, currency),
  CONSTRAINT holds_resolved_chk CHECK ((status = 'active') = (resolved_at IS NULL)),
  CONSTRAINT holds_captured_chk CHECK (status <> 'captured' OR ledger_transaction_id IS NOT NULL)
);
CREATE INDEX holds_active_account_idx ON holds (account_id) WHERE status = 'active';

CREATE FUNCTION holds_enforce_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'active' THEN
    RAISE EXCEPTION 'Hold % is already % and cannot change', OLD.id, OLD.status USING ERRCODE = '23514';
  END IF;
  IF NEW.account_id <> OLD.account_id OR NEW.currency <> OLD.currency OR NEW.amount <> OLD.amount
     OR NEW.reason <> OLD.reason OR NEW.reference IS DISTINCT FROM OLD.reference
     OR NEW.created_at <> OLD.created_at OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'Hold % core fields are immutable', OLD.id USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER trg_holds_transition BEFORE UPDATE ON holds
  FOR EACH ROW EXECUTE FUNCTION holds_enforce_transition();
CREATE TRIGGER trg_holds_no_delete BEFORE DELETE ON holds
  FOR EACH ROW EXECUTE FUNCTION prevent_modification();

-- Available balance = posted balance - active holds
CREATE VIEW account_available_balances AS
SELECT b.account_id,
       b.currency,
       b.posted_balance,
       COALESCE(h.held, 0)::bigint                     AS held_amount,
       (b.posted_balance - COALESCE(h.held, 0))::bigint AS available_balance
FROM account_balances b
LEFT JOIN (
  SELECT account_id, SUM(amount) AS held
  FROM holds
  WHERE status = 'active'
  GROUP BY account_id
) h ON h.account_id = b.account_id;

-- =========================================================
-- 4. Settlements (from the simulated payment provider)
-- =========================================================
CREATE TABLE settlements (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider                text NOT NULL,
  provider_settlement_id  text NOT NULL,
  currency                text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  gross_amount            bigint NOT NULL CHECK (gross_amount >= 0),
  fee_amount              bigint NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
  net_amount              bigint NOT NULL,
  status                  text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'settled', 'failed')),
  ledger_transaction_id   uuid UNIQUE REFERENCES ledger_transactions (id),
  failure_reason          text,
  settled_at              timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT settlements_provider_ref_uq UNIQUE (provider, provider_settlement_id),
  CONSTRAINT settlements_fee_chk CHECK (fee_amount <= gross_amount),
  CONSTRAINT settlements_net_chk CHECK (net_amount = gross_amount - fee_amount),
  CONSTRAINT settlements_settled_chk CHECK (
    status <> 'settled' OR (ledger_transaction_id IS NOT NULL AND settled_at IS NOT NULL)),
  CONSTRAINT settlements_failed_chk CHECK (status <> 'failed' OR failure_reason IS NOT NULL)
);
CREATE INDEX settlements_status_idx ON settlements (status);

CREATE FUNCTION settlements_enforce_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'Settlement % is already % and cannot change', OLD.id, OLD.status USING ERRCODE = '23514';
  END IF;
  IF NEW.provider <> OLD.provider OR NEW.provider_settlement_id <> OLD.provider_settlement_id
     OR NEW.currency <> OLD.currency OR NEW.gross_amount <> OLD.gross_amount
     OR NEW.fee_amount <> OLD.fee_amount OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Settlement % core fields are immutable', OLD.id USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER trg_settlements_transition BEFORE UPDATE ON settlements
  FOR EACH ROW EXECUTE FUNCTION settlements_enforce_transition();
CREATE TRIGGER trg_settlements_no_delete BEFORE DELETE ON settlements
  FOR EACH ROW EXECUTE FUNCTION prevent_modification();

-- =========================================================
-- 5. Audit log (append-only)
-- =========================================================
CREATE TABLE audit_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  actor_type    text NOT NULL CHECK (actor_type IN ('customer', 'staff', 'system')),
  actor_id      text,
  action        text NOT NULL,
  entity_type   text NOT NULL,
  entity_id     text NOT NULL,
  request_id    text,
  before_state  jsonb,
  after_state   jsonb,
  metadata      jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT audit_actor_chk CHECK (actor_type = 'system' OR actor_id IS NOT NULL)
);
CREATE INDEX audit_log_entity_idx ON audit_log (entity_type, entity_id, occurred_at);
CREATE INDEX audit_log_occurred_idx ON audit_log (occurred_at);

CREATE TRIGGER trg_audit_immutable BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION prevent_modification();
CREATE TRIGGER trg_audit_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_modification();

-- Down Migration
DROP TABLE IF EXISTS audit_log;
DROP TABLE IF EXISTS settlements;
DROP VIEW IF EXISTS account_available_balances;
DROP TABLE IF EXISTS holds;
DROP VIEW IF EXISTS account_balances;
DROP TABLE IF EXISTS ledger_entries;
DROP TABLE IF EXISTS ledger_transactions;
DROP TABLE IF EXISTS ledger_accounts;
DROP TABLE IF EXISTS customers;
DROP FUNCTION IF EXISTS settlements_enforce_transition();
DROP FUNCTION IF EXISTS holds_enforce_transition();
DROP FUNCTION IF EXISTS ledger_assert_non_negative();
DROP FUNCTION IF EXISTS ledger_assert_transaction_balanced();
DROP FUNCTION IF EXISTS ledger_entries_before_insert();
DROP FUNCTION IF EXISTS ledger_transactions_before_insert();
DROP FUNCTION IF EXISTS prevent_modification();