-- Up Migration

-- A customer's complaint about one ledger transaction on their wallet.
-- A dispute never moves money itself; a refund or reversal does that.
CREATE TABLE disputes (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id            uuid NOT NULL REFERENCES customers (id),
  wallet_id              uuid NOT NULL REFERENCES ledger_accounts (id),
  ledger_transaction_id  uuid NOT NULL REFERENCES ledger_transactions (id),
  reason                 text NOT NULL CHECK (length(reason) BETWEEN 10 AND 1000),
  status                 text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'rejected')),
  resolution_note        text,
  resolved_by            uuid REFERENCES users (id),
  resolved_at            timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  -- An open dispute has no resolution; a closed one must have all of it.
  CONSTRAINT disputes_resolution_chk CHECK (
    (status = 'open') = (resolution_note IS NULL AND resolved_by IS NULL AND resolved_at IS NULL)
  )
);
-- Only one OPEN dispute per transaction (a new one is allowed after it is closed).
CREATE UNIQUE INDEX disputes_one_open_per_tx ON disputes (ledger_transaction_id) WHERE status = 'open';
CREATE INDEX disputes_customer_idx ON disputes (customer_id, created_at DESC, id DESC);
CREATE INDEX disputes_status_idx ON disputes (status, created_at DESC, id DESC);

-- Allowed: open -> resolved | rejected. Everything else about a dispute is fixed.
CREATE FUNCTION disputes_enforce_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> OLD.status AND NOT (OLD.status = 'open' AND NEW.status IN ('resolved', 'rejected')) THEN
    RAISE EXCEPTION 'Dispute % cannot change from % to %', OLD.id, OLD.status, NEW.status USING ERRCODE = '23514';
  END IF;
  IF NEW.customer_id <> OLD.customer_id OR NEW.wallet_id <> OLD.wallet_id
     OR NEW.ledger_transaction_id <> OLD.ledger_transaction_id OR NEW.reason <> OLD.reason
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Dispute % core fields are immutable', OLD.id USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER trg_disputes_transition BEFORE UPDATE ON disputes
  FOR EACH ROW EXECUTE FUNCTION disputes_enforce_transition();
CREATE TRIGGER trg_disputes_no_delete BEFORE DELETE ON disputes
  FOR EACH ROW EXECUTE FUNCTION prevent_modification();

-- Down Migration
DROP TABLE IF EXISTS disputes;
DROP FUNCTION IF EXISTS disputes_enforce_transition();