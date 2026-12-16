import type { Db } from '../../db';

// Statement days are Indian days: wallets are in INR.
const DAY_START = (param: string) => `(${param}::date)::timestamp AT TIME ZONE 'Asia/Kolkata'`;

export async function findWallet(db: Db, walletId: string) {
  const { rows } = await db.query<{ id: string; customer_id: string; currency: string; account_number: string | null }>(
    `SELECT id, customer_id, currency, account_number FROM ledger_accounts WHERE id = $1 AND customer_id IS NOT NULL`,
    [walletId],
  );
  return rows[0];
}

/** Wallet balance (credits minus debits) before the start of the given day. */
export async function balanceBefore(db: Db, walletId: string, day: string): Promise<bigint> {
  const { rows } = await db.query<{ balance: string }>(
    `SELECT COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount ELSE -amount END), 0)::text AS balance
     FROM ledger_entries
     WHERE account_id = $1 AND created_at < ${DAY_START('$2')}`,
    [walletId, day],
  );
  return BigInt(rows[0].balance);
}

export type StatementEntryRow = {
  id: string;
  transaction_id: string;
  type: string;
  description: string | null;
  direction: 'debit' | 'credit';
  amount: string;
  created_at: Date;
};

/** Entries from the start of `from` up to the end of `to` (both inclusive), oldest first. */
export async function entriesBetween(db: Db, walletId: string, from: string, to: string, limit: number) {
  const { rows } = await db.query<StatementEntryRow>(
    `SELECT e.id, e.transaction_id, t.type, t.description, e.direction, e.amount::text AS amount, e.created_at
     FROM ledger_entries e
     JOIN ledger_transactions t ON t.id = e.transaction_id
     WHERE e.account_id = $1
       AND e.created_at >= ${DAY_START('$2')}
       AND e.created_at < ${DAY_START('($3::date + 1)')}
     ORDER BY e.created_at, e.id
     LIMIT $4`,
    [walletId, from, to, limit],
  );
  return rows;
}