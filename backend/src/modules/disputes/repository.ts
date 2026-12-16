import type { Db } from '../../db';

export type DisputeRow = {
  id: string;
  customer_id: string;
  wallet_id: string;
  ledger_transaction_id: string;
  reason: string;
  status: 'open' | 'resolved' | 'rejected';
  resolution_note: string | null;
  resolved_by: string | null;
  resolved_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

const COLS = `id, customer_id, wallet_id, ledger_transaction_id, reason, status,
  resolution_note, resolved_by, resolved_at, created_at, updated_at`;

export async function findCustomerWallet(db: Db, walletId: string) {
  const { rows } = await db.query<{ id: string; customer_id: string }>(
    `SELECT id, customer_id FROM ledger_accounts WHERE id = $1 AND customer_id IS NOT NULL`,
    [walletId],
  );
  return rows[0];
}

/** True if the ledger transaction has an entry on this wallet. */
export async function transactionTouchesWallet(db: Db, transactionId: string, walletId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `SELECT 1 FROM ledger_entries WHERE transaction_id = $1 AND account_id = $2 LIMIT 1`,
    [transactionId, walletId],
  );
  return (rowCount ?? 0) > 0;
}

export async function insertDispute(
  db: Db,
  p: { customerId: string; walletId: string; transactionId: string; reason: string },
): Promise<DisputeRow> {
  const { rows } = await db.query<DisputeRow>(
    `INSERT INTO disputes (customer_id, wallet_id, ledger_transaction_id, reason)
     VALUES ($1, $2, $3, $4) RETURNING ${COLS}`,
    [p.customerId, p.walletId, p.transactionId, p.reason],
  );
  return rows[0];
}

export async function findDispute(db: Db, id: string, forUpdate = false): Promise<DisputeRow | undefined> {
  const { rows } = await db.query<DisputeRow>(
    `SELECT ${COLS} FROM disputes WHERE id = $1 ${forUpdate ? 'FOR UPDATE' : ''}`,
    [id],
  );
  return rows[0];
}

/** Newest first. The cursor is the id of the last dispute on the previous page. */
export async function listDisputes(
  db: Db,
  f: { customerId?: string; status?: string; limit: number; afterId?: string },
): Promise<DisputeRow[]> {
  const { rows } = await db.query<DisputeRow>(
    `SELECT ${COLS} FROM disputes
     WHERE ($1::uuid IS NULL OR customer_id = $1)
       AND ($2::text IS NULL OR status = $2)
       AND ($3::uuid IS NULL OR (created_at, id) < (SELECT d.created_at, d.id FROM disputes d WHERE d.id = $3))
     ORDER BY created_at DESC, id DESC
     LIMIT $4`,
    [f.customerId ?? null, f.status ?? null, f.afterId ?? null, f.limit],
  );
  return rows;
}

export async function closeDispute(
  db: Db,
  p: { id: string; outcome: 'resolved' | 'rejected'; note: string; userId: string },
): Promise<DisputeRow | undefined> {
  const { rows } = await db.query<DisputeRow>(
    `UPDATE disputes
     SET status = $2, resolution_note = $3, resolved_by = $4, resolved_at = now()
     WHERE id = $1 AND status = 'open'
     RETURNING ${COLS}`,
    [p.id, p.outcome, p.note, p.userId],
  );
  return rows[0];
}