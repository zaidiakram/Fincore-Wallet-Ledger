import type { Db } from '../../db';
import type { HistoryQuery } from './schema';

// ---------- customers ----------
export type CustomerRow = { id: string; full_name: string; email: string; status: string; created_at: Date };

export async function findCustomer(db: Db, id: string): Promise<CustomerRow | undefined> {
  const { rows } = await db.query<CustomerRow>(
    `SELECT id, full_name, email, status, created_at FROM customers WHERE id = $1`,
    [id],
  );
  return rows[0];
}

// ---------- wallets ----------
export type WalletRow = {
  id: string;
  customer_id: string;
  account_number: string;
  currency: string;
  status: string;
  created_at: Date;
  posted_balance: string;
  held_amount: string;
  available_balance: string;
};

const WALLET_SELECT = `
  SELECT a.id, a.customer_id, a.account_number, a.currency, a.status, a.created_at,
         b.posted_balance, b.held_amount, b.available_balance
  FROM ledger_accounts a
  JOIN account_available_balances b ON b.account_id = a.id`;

export async function listWallets(db: Db, customerId: string): Promise<WalletRow[]> {
  const { rows } = await db.query<WalletRow>(
    `${WALLET_SELECT} WHERE a.customer_id = $1 ORDER BY a.created_at`,
    [customerId],
  );
  return rows;
}

export async function findWallet(db: Db, walletId: string): Promise<WalletRow | undefined> {
  // Only customer wallets; internal system accounts are never exposed.
  const { rows } = await db.query<WalletRow>(
    `${WALLET_SELECT} WHERE a.id = $1 AND a.customer_id IS NOT NULL`,
    [walletId],
  );
  return rows[0];
}

export async function insertWallet(db: Db, customerId: string, currency: string, accountNumber: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO ledger_accounts (customer_id, name, type, currency, account_number)
     VALUES ($1, 'Wallet', 'liability', $2, $3) RETURNING id`,
    [customerId, currency, accountNumber],
  );
  return rows[0].id;
}

export async function findWalletByAccountNumber(db: Db, accountNumber: string) {
  const { rows } = await db.query<{ id: string; customer_id: string | null; currency: string; status: string }>(
    `SELECT id, customer_id, currency, status FROM ledger_accounts WHERE account_number = $1`,
    [accountNumber],
  );
  return rows[0];
}

// ---------- transaction history ----------
export type HistoryRow = {
  id: string;
  transaction_id: string;
  type: string;
  direction: 'debit' | 'credit';
  amount: string;
  currency: string;
  description: string | null;
  created_at: Date;
  reversed: boolean;
};

export async function walletHistory(db: Db, walletId: string, q: HistoryQuery): Promise<HistoryRow[]> {
  const where = ['e.account_id = $1'];
  const params: unknown[] = [walletId];
  const add = (condition: string, value: unknown) => {
    params.push(value);
    where.push(`${condition} $${params.length}`);
  };
  if (q.before) add('e.id <', q.before);
  if (q.type) add('t.type =', q.type);
  if (q.from) add('e.created_at >=', q.from);
  if (q.to) add('e.created_at <', q.to);
  params.push(q.limit + 1); // one extra row tells us if there is a next page

  const { rows } = await db.query<HistoryRow>(
    `SELECT e.id, e.transaction_id, t.type, e.direction, e.amount, e.currency, t.description, e.created_at,
            EXISTS (SELECT 1 FROM ledger_transactions r WHERE r.reverses_transaction_id = t.id) AS reversed
     FROM ledger_entries e
     JOIN ledger_transactions t ON t.id = e.transaction_id
     WHERE ${where.join(' AND ')}
     ORDER BY e.id DESC
     LIMIT $${params.length}`,
    params,
  );
  return rows;
}

// ---------- beneficiaries ----------
export type BeneficiaryRow = {
  id: string;
  nickname: string;
  created_at: Date;
  account_number: string;
  currency: string;
};

export async function listBeneficiaries(db: Db, customerId: string): Promise<BeneficiaryRow[]> {
  const { rows } = await db.query<BeneficiaryRow>(
    `SELECT b.id, b.nickname, b.created_at, a.account_number, a.currency
     FROM beneficiaries b
     JOIN ledger_accounts a ON a.id = b.beneficiary_account_id
     WHERE b.customer_id = $1 AND b.status = 'active'
     ORDER BY b.created_at DESC`,
    [customerId],
  );
  return rows;
}

export async function insertBeneficiary(db: Db, customerId: string, accountId: string, nickname: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO beneficiaries (customer_id, beneficiary_account_id, nickname)
     VALUES ($1, $2, $3) RETURNING id`,
    [customerId, accountId, nickname],
  );
  return rows[0].id;
}

/** Marks as removed. Returns false if it did not exist, was not this customer's, or was already removed. */
export async function removeBeneficiary(db: Db, customerId: string, beneficiaryId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE beneficiaries SET status = 'removed', removed_at = now()
     WHERE id = $1 AND customer_id = $2 AND status = 'active'`,
    [beneficiaryId, customerId],
  );
  return rowCount === 1;
}