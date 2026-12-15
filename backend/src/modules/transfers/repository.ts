import type { Db } from '../../db';

export type TransferRow = {
  id: string;
  customer_id: string;
  from_account_id: string;
  to_account_id: string;
  amount: string;
  currency: string;
  description: string | null;
  status: 'completed' | 'failed' | 'reversed';
  failure_reason: string | null;
  ledger_transaction_id: string | null;
  reversal_transaction_id: string | null;
  reversal_reason: string | null;
  created_at: Date;
  updated_at: Date;
};

const COLS = `id, customer_id, from_account_id, to_account_id, amount, currency, description, status,
  failure_reason, ledger_transaction_id, reversal_transaction_id, reversal_reason, created_at, updated_at`;

// ---------- accounts ----------
export async function findCustomerWallet(db: Db, walletId: string) {
  const { rows } = await db.query<{ id: string; customer_id: string; currency: string; status: string }>(
    `SELECT id, customer_id, currency, status FROM ledger_accounts WHERE id = $1 AND customer_id IS NOT NULL`,
    [walletId],
  );
  return rows[0];
}

/** The wallet behind one of this customer's ACTIVE beneficiaries. */
export async function findBeneficiaryAccount(db: Db, customerId: string, beneficiaryId: string) {
  const { rows } = await db.query<{ account_id: string; currency: string; status: string }>(
    `SELECT a.id AS account_id, a.currency, a.status
     FROM beneficiaries b JOIN ledger_accounts a ON a.id = b.beneficiary_account_id
     WHERE b.id = $1 AND b.customer_id = $2 AND b.status = 'active'`,
    [beneficiaryId, customerId],
  );
  return rows[0];
}

/**
 * Pessimistic lock on the wallet rows. Locks are always taken in sorted id order,
 * so two transfers A->B and B->A cannot deadlock each other.
 */
export async function lockAccounts(db: Db, accountIds: string[]): Promise<void> {
  for (const id of [...new Set(accountIds)].sort()) {
    await db.query('SELECT id FROM ledger_accounts WHERE id = $1 FOR UPDATE', [id]);
  }
}

/** Posted balance minus active holds. Call only after lockAccounts. */
export async function availableBalance(db: Db, accountId: string): Promise<bigint> {
  const { rows } = await db.query<{ available_balance: string }>(
    `SELECT available_balance FROM account_available_balances WHERE account_id = $1`,
    [accountId],
  );
  return BigInt(rows[0].available_balance);
}

/** Posts one balanced double-entry transaction: debit one account, credit the other. */
export async function postLedgerMovement(
  db: Db,
  p: {
    type: 'transfer' | 'reversal' | 'refund';
    idempotencyKey: string;
    reversesId?: string | null;
    description?: string | null;
    debitAccountId: string;
    creditAccountId: string;
    amount: string;
    currency: string;
  },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO ledger_transactions (type, idempotency_key, reverses_transaction_id, description)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [p.type, p.idempotencyKey, p.reversesId ?? null, p.description ?? null],
  );
  const txId = rows[0].id;
  await db.query(
    `INSERT INTO ledger_entries (transaction_id, account_id, currency, direction, amount)
     VALUES ($1, $2, $4, 'debit', $5), ($1, $3, $4, 'credit', $5)`,
    [txId, p.debitAccountId, p.creditAccountId, p.currency, p.amount],
  );
  return txId;
}

// ---------- transfers ----------
export async function insertTransfer(
  db: Db,
  t: {
    id: string;
    customerId: string;
    fromAccountId: string;
    toAccountId: string;
    amount: string;
    currency: string;
    description: string | null;
    status: 'completed' | 'failed';
    failureReason: string | null;
    ledgerTransactionId: string | null;
  },
): Promise<TransferRow> {
  const { rows } = await db.query<TransferRow>(
    `INSERT INTO transfers (id, customer_id, from_account_id, to_account_id, amount, currency,
                            description, status, failure_reason, ledger_transaction_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${COLS}`,
    [t.id, t.customerId, t.fromAccountId, t.toAccountId, t.amount, t.currency,
     t.description, t.status, t.failureReason, t.ledgerTransactionId],
  );
  return rows[0];
}

export async function findTransfer(db: Db, id: string, forUpdate = false): Promise<TransferRow | undefined> {
  const { rows } = await db.query<TransferRow>(
    `SELECT ${COLS} FROM transfers WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`,
    [id],
  );
  return rows[0];
}

export async function markReversed(
  db: Db, id: string, reversalTxId: string, userId: string, reason: string,
): Promise<TransferRow> {
  const { rows } = await db.query<TransferRow>(
    `UPDATE transfers
     SET status = 'reversed', reversal_transaction_id = $2, reversed_by = $3, reversal_reason = $4
     WHERE id = $1 RETURNING ${COLS}`,
    [id, reversalTxId, userId, reason],
  );
  return rows[0];
}

// ---------- idempotency ----------
/**
 * Tries to claim (user, key). Returns false if it already exists.
 * If another request with the same key is still running, PostgreSQL makes this
 * INSERT wait until that request commits, so the stored response is then visible.
 */
export async function claimIdempotencyKey(db: Db, userId: string, key: string, requestHash: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `INSERT INTO idempotency_keys (user_id, key, request_hash) VALUES ($1, $2, $3)
     ON CONFLICT DO NOTHING`,
    [userId, key, requestHash],
  );
  return rowCount === 1;
}

export async function findIdempotencyRecord(db: Db, userId: string, key: string) {
  const { rows } = await db.query<{
    request_hash: string;
    response_status: number | null;
    response_body: Record<string, unknown> | null;
  }>(
    `SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE user_id = $1 AND key = $2`,
    [userId, key],
  );
  return rows[0];
}

export async function saveIdempotencyResponse(
  db: Db, userId: string, key: string, status: number, body: Record<string, unknown>,
): Promise<void> {
  await db.query(
    `UPDATE idempotency_keys SET response_status = $3, response_body = $4 WHERE user_id = $1 AND key = $2`,
    [userId, key, status, JSON.stringify(body)],
  );
}