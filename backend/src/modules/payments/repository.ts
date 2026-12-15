import type { Db } from '../../db';

export type PaymentIntentRow = {
  id: string;
  customer_id: string;
  wallet_id: string;
  amount: string;
  currency: string;
  provider: string;
  provider_reference: string | null;
  checkout_url: string | null;
  status: 'pending' | 'succeeded' | 'failed' | 'expired' | 'refunded';
  failure_reason: string | null;
  request_hash: string;
  created_at: Date;
  updated_at: Date;
};

const COLS = `id, customer_id, wallet_id, amount, currency, provider, provider_reference, checkout_url,
  status, failure_reason, request_hash, created_at, updated_at`;

export async function findCustomerWallet(db: Db, walletId: string) {
  const { rows } = await db.query<{ id: string; customer_id: string; currency: string; status: string }>(
    `SELECT id, customer_id, currency, status FROM ledger_accounts WHERE id = $1 AND customer_id IS NOT NULL`,
    [walletId],
  );
  return rows[0];
}

/** Returns the new row, or undefined if this customer already used this idempotency key. */
export async function insertIntent(
  db: Db,
  p: {
    id: string; customerId: string; walletId: string; amount: string; currency: string;
    provider: string; idempotencyKey: string; requestHash: string;
  },
): Promise<PaymentIntentRow | undefined> {
  const { rows } = await db.query<PaymentIntentRow>(
    `INSERT INTO payment_intents (id, customer_id, wallet_id, amount, currency, provider, idempotency_key, request_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (customer_id, idempotency_key) DO NOTHING
     RETURNING ${COLS}`,
    [p.id, p.customerId, p.walletId, p.amount, p.currency, p.provider, p.idempotencyKey, p.requestHash],
  );
  return rows[0];
}

export async function findByIdempotencyKey(db: Db, customerId: string, key: string) {
  const { rows } = await db.query<PaymentIntentRow>(
    `SELECT ${COLS} FROM payment_intents WHERE customer_id = $1 AND idempotency_key = $2`,
    [customerId, key],
  );
  return rows[0];
}

export async function findIntent(db: Db, id: string) {
  const { rows } = await db.query<PaymentIntentRow>(`SELECT ${COLS} FROM payment_intents WHERE id = $1`, [id]);
  return rows[0];
}

export async function attachProviderLink(db: Db, id: string, reference: string, url: string) {
  const { rows } = await db.query<PaymentIntentRow>(
    `UPDATE payment_intents SET provider_reference = $2, checkout_url = $3
     WHERE id = $1 AND status = 'pending' RETURNING ${COLS}`,
    [id, reference, url],
  );
  return rows[0];
}

export async function markFailed(db: Db, id: string, reason: string) {
  const { rows } = await db.query<PaymentIntentRow>(
    `UPDATE payment_intents SET status = 'failed', failure_reason = $2
     WHERE id = $1 AND status = 'pending' RETURNING ${COLS}`,
    [id, reason],
  );
  return rows[0];
}