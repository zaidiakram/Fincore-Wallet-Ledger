-- Up Migration

-- Users of all five roles. Customers are linked to a customer profile.
CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          text NOT NULL CHECK (position('@' IN email) > 1),
  password_hash  text NOT NULL CHECK (password_hash LIKE 'scrypt$%'),
  role           text NOT NULL CHECK (role IN (
                   'customer', 'support_agent', 'operations_analyst',
                   'finance_admin', 'platform_admin')),
  customer_id    uuid UNIQUE REFERENCES customers (id) ON DELETE RESTRICT,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  -- A customer user must have a customer profile; staff users must not
  CONSTRAINT users_customer_role_chk CHECK ((role = 'customer') = (customer_id IS NOT NULL))
);
CREATE UNIQUE INDEX users_email_lower_uq ON users (lower(email));

-- One-time MFA codes (simulated SMS). Only the hash is stored.
CREATE TABLE mfa_challenges (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users (id),
  code_hash    text NOT NULL,
  attempts     int NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  expires_at   timestamptz NOT NULL,
  consumed_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mfa_challenges_user_idx ON mfa_challenges (user_id);

-- Refresh-token sessions. Only the hash is stored; revoked on logout or rotation.
CREATE TABLE sessions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL REFERENCES users (id),
  refresh_token_hash  text NOT NULL UNIQUE,
  expires_at          timestamptz NOT NULL,
  revoked_at          timestamptz,
  revoked_reason      text,
  replaced_by         uuid REFERENCES sessions (id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_used_at        timestamptz
);
CREATE INDEX sessions_user_active_idx ON sessions (user_id) WHERE revoked_at IS NULL;

-- Down Migration
DROP TABLE IF EXISTS sessions;
DROP TABLE IF EXISTS mfa_challenges;
DROP TABLE IF EXISTS users;