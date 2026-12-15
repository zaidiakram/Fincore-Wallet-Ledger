-- Up Migration


ALTER TABLE payment_intents
  ADD COLUMN provider_refund_id            text UNIQUE,
  ADD COLUMN refund_ledger_transaction_id  uuid UNIQUE REFERENCES ledger_transactions (id),
  ADD COLUMN refund_reason                 text,
  ADD COLUMN refunded_by                   uuid REFERENCES users (id),
  ADD COLUMN refunded_at                   timestamptz,
  ADD CONSTRAINT payment_intents_refunded_chk CHECK (
    (status = 'refunded') = (
      provider_refund_id IS NOT NULL AND refund_ledger_transaction_id IS NOT NULL
      AND refunded_by IS NOT NULL AND refunded_at IS NOT NULL
    )
  );

-- Down Migration
ALTER TABLE payment_intents
  DROP CONSTRAINT IF EXISTS payment_intents_refunded_chk,
  DROP COLUMN IF EXISTS refunded_at,
  DROP COLUMN IF EXISTS refunded_by,
  DROP COLUMN IF EXISTS refund_reason,
  DROP COLUMN IF EXISTS refund_ledger_transaction_id,
  DROP COLUMN IF EXISTS provider_refund_id;