-- Up Migration

-- One row per transfer request (successful or failed).
CREATE TABLE transfers (
  id                       uuid PRIMARY KEY,
  customer_id              uuid NOT NULL REFERENCES customers (id),
  from_account_id          uuid NOT NULL REFERENCES ledger_accounts (id),
  to_account_id            uuid NOT NULL REFERENCES ledger_accounts (id),
  amount                   bigint NOT NULL CHECK (amount > 0),
  currency                 text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  description              text CHECK (description IS NULL OR length(description) <= 140),
  status                   text NOT NULL CHECK (status IN ('completed', 'failed', 'reversed')),
  failure_reason           text,
  ledger_transaction_id    uuid UNIQUE REFERENCES ledger_transactions (id),
  reversal_transaction_id  uuid UNIQUE REFERENCES ledger_transactions (id),
  reversed_by              uuid REFERENCES users (id),
  reversal_reason          text,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transfers_distinct_accounts_chk CHECK (from_account_id <> to_account_id),
  CONSTRAINT transfers_failed_reason_chk CHECK ((status = 'failed') = (failure_reason IS NOT NULL)),
  CONSTRAINT transfers_posted_chk CHECK (status = 'failed' OR ledger_transaction_id IS NOT NULL),
  CONSTRAINT transfers_reversed_chk CHECK ((status = 'reversed') = (reversal_transaction_id IS NOT NULL))
);
CREATE INDEX transfers_customer_idx ON transfers (customer_id, created_at DESC);

-- Allowed state change: completed -> reversed. Everything else is rejected.
CREATE FUNCTION transfers_enforce_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT (OLD.status = 'completed' AND NEW.status = 'reversed') THEN
    RAISE EXCEPTION 'Transfer % cannot change from % to %', OLD.id, OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;
  IF NEW.amount <> OLD.amount OR NEW.currency <> OLD.currency
     OR NEW.from_account_id <> OLD.from_account_id OR NEW.to_account_id <> OLD.to_account_id
     OR NEW.customer_id <> OLD.customer_id
     OR NEW.ledger_transaction_id IS DISTINCT FROM OLD.ledger_transaction_id THEN
    RAISE EXCEPTION 'Transfer % core fields are immutable', OLD.id USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER trg_transfers_transition BEFORE UPDATE ON transfers
  FOR EACH ROW EXECUTE FUNCTION transfers_enforce_transition();
CREATE TRIGGER trg_transfers_no_delete BEFORE DELETE ON transfers
  FOR EACH ROW EXECUTE FUNCTION prevent_modification();

-- Idempotency: the first response for (user, key) is stored and replayed on retries.
CREATE TABLE idempotency_keys (
  user_id          uuid NOT NULL REFERENCES users (id),
  key              text NOT NULL CHECK (length(key) BETWEEN 8 AND 255),
  request_hash     text NOT NULL,
  response_status  int,
  response_body    jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key),
  CONSTRAINT idempotency_response_chk CHECK ((response_status IS NULL) = (response_body IS NULL))
);

-- Down Migration
DROP TABLE IF EXISTS idempotency_keys;
DROP TABLE IF EXISTS transfers;
DROP FUNCTION IF EXISTS transfers_enforce_transition();