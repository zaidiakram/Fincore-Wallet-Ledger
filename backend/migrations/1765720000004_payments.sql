-- Up Migration

-- Money coming INTO a wallet from the payment provider (Razorpay, test mode).
CREATE TABLE payment_intents (
  id                     uuid PRIMARY KEY,
  customer_id            uuid NOT NULL REFERENCES customers (id),
  wallet_id              uuid NOT NULL REFERENCES ledger_accounts (id),
  amount                 bigint NOT NULL CHECK (amount > 0),
  currency               text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  provider               text NOT NULL,
  provider_reference     text UNIQUE,   -- provider's payment link id
  provider_payment_id    text UNIQUE,   -- provider's payment id, once paid
  checkout_url           text,
  status                 text NOT NULL DEFAULT 'pending'
                           CHECK (status IN ('pending', 'succeeded', 'failed', 'expired', 'refunded')),
  failure_reason         text,
  ledger_transaction_id  uuid UNIQUE REFERENCES ledger_transactions (id),
  idempotency_key        text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 255),
  request_hash           text NOT NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payment_intents_idempotency_uq UNIQUE (customer_id, idempotency_key),
  CONSTRAINT payment_intents_failed_chk CHECK ((status = 'failed') = (failure_reason IS NOT NULL)),
  CONSTRAINT payment_intents_credited_chk
    CHECK (status NOT IN ('succeeded', 'refunded') OR ledger_transaction_id IS NOT NULL)
);
CREATE INDEX payment_intents_customer_idx ON payment_intents (customer_id, created_at DESC);

-- Allowed: pending -> succeeded | failed | expired, and succeeded -> refunded.
CREATE FUNCTION payment_intents_enforce_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status IN ('succeeded', 'failed', 'expired'))
    OR (OLD.status = 'succeeded' AND NEW.status = 'refunded')
  ) THEN
    RAISE EXCEPTION 'Payment intent % cannot change from % to %', OLD.id, OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;
  IF NEW.amount <> OLD.amount OR NEW.currency <> OLD.currency
     OR NEW.wallet_id <> OLD.wallet_id OR NEW.customer_id <> OLD.customer_id
     OR NEW.idempotency_key <> OLD.idempotency_key
     OR (OLD.provider_reference IS NOT NULL AND NEW.provider_reference IS DISTINCT FROM OLD.provider_reference)
     OR (OLD.ledger_transaction_id IS NOT NULL AND NEW.ledger_transaction_id IS DISTINCT FROM OLD.ledger_transaction_id) THEN
    RAISE EXCEPTION 'Payment intent % core fields are immutable', OLD.id USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER trg_payment_intents_transition BEFORE UPDATE ON payment_intents
  FOR EACH ROW EXECUTE FUNCTION payment_intents_enforce_transition();
CREATE TRIGGER trg_payment_intents_no_delete BEFORE DELETE ON payment_intents
  FOR EACH ROW EXECUTE FUNCTION prevent_modification();

-- Every webhook received. The primary key makes duplicate deliveries impossible to process twice.
CREATE TABLE webhook_events (
  provider      text NOT NULL,
  event_id      text NOT NULL,
  event_type    text NOT NULL,
  payload       jsonb NOT NULL,
  received_at   timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz,
  attempts      int NOT NULL DEFAULT 0,
  last_error    text,
  PRIMARY KEY (provider, event_id)
);

-- Down Migration
DROP TABLE IF EXISTS webhook_events;
DROP TABLE IF EXISTS payment_intents;
DROP FUNCTION IF EXISTS payment_intents_enforce_transition();