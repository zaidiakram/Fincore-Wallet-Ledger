-- Up Migration

-- Optional phone for (simulated) SMS. E.164 format, e.g. +919876543210
ALTER TABLE customers ADD COLUMN phone text CHECK (phone ~ '^\+[1-9][0-9]{7,14}$');

-- Outbox: rows are written in the SAME transaction as the money movement,
-- then sent by the worker. A rolled-back credit can never send a "money added" message.
CREATE TABLE notifications (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id          uuid NOT NULL REFERENCES customers (id),
  channel              text NOT NULL CHECK (channel IN ('email', 'sms')),
  template             text NOT NULL,
  recipient            text NOT NULL,
  payload              jsonb NOT NULL DEFAULT '{}',
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts             int NOT NULL DEFAULT 0,
  last_error           text,
  provider             text,           -- 'ethereal' (email sandbox) or 'simulated' (SMS)
  provider_message_id  text,
  preview_url          text,           -- Ethereal link to view the email
  created_at           timestamptz NOT NULL DEFAULT now(),
  sent_at              timestamptz,
  CONSTRAINT notifications_sent_chk CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);
CREATE INDEX notifications_status_idx ON notifications (status, created_at);

-- Down Migration
DROP TABLE IF EXISTS notifications;
ALTER TABLE customers DROP COLUMN IF EXISTS phone;