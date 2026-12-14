import { randomUUID } from 'node:crypto';
import pg from 'pg';

const url = process.env.DATABASE_URL_TEST;
if (!url || !/_test(\?|$)/.test(url)) {
  throw new Error('DATABASE_URL_TEST must point to a *_test database');
}

export const pool = new pg.Pool({ connectionString: url });

/** Runs fn inside a DB transaction that is ALWAYS rolled back. */
export async function inTx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    return await fn(c);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

/** Runs deferred checks now (what COMMIT would do). */
export async function checkConstraints(c: pg.PoolClient) {
  await c.query('SET CONSTRAINTS ALL IMMEDIATE');
}

export async function systemAccount(c: pg.PoolClient, code: string): Promise<string> {
  const { rows } = await c.query('SELECT id FROM ledger_accounts WHERE code = $1', [code]);
  return rows[0].id;
}

export async function createWallet(c: pg.PoolClient, currency = 'INR'): Promise<string> {
  const customer = await c.query(
    `INSERT INTO customers (full_name, email) VALUES ('Test User', $1) RETURNING id`,
    [`user_${randomUUID()}@example.test`],
  );
  const account = await c.query(
    `INSERT INTO ledger_accounts (customer_id, name, type, currency)
     VALUES ($1, 'Wallet', 'liability', $2) RETURNING id`,
    [customer.rows[0].id, currency],
  );
  return account.rows[0].id;
}

export type Entry = {
  accountId: string;
  direction: 'debit' | 'credit';
  amount: string;
  currency?: string;
};

export async function postTransaction(
  c: pg.PoolClient,
  opts: { type: string; entries: Entry[]; idempotencyKey?: string; reversesId?: string },
): Promise<string> {
  const { rows } = await c.query(
    `INSERT INTO ledger_transactions (type, idempotency_key, reverses_transaction_id)
     VALUES ($1, $2, $3) RETURNING id`,
    [opts.type, opts.idempotencyKey ?? null, opts.reversesId ?? null],
  );
  const txId: string = rows[0].id;
  for (const e of opts.entries) {
    await c.query(
      `INSERT INTO ledger_entries (transaction_id, account_id, currency, direction, amount)
       VALUES ($1, $2, $3, $4, $5)`,
      [txId, e.accountId, e.currency ?? 'INR', e.direction, e.amount],
    );
  }
  return txId;
}

export async function balanceOf(c: pg.PoolClient, accountId: string) {
  const { rows } = await c.query(
    `SELECT posted_balance, held_amount, available_balance
     FROM account_available_balances WHERE account_id = $1`,
    [accountId],
  );
  return rows[0] as { posted_balance: string; held_amount: string; available_balance: string };
}

/** Deposit: money comes from the settlement account into a wallet. */
export async function deposit(c: pg.PoolClient, walletId: string, amount: string) {
  const cash = await systemAccount(c, 'SYS_SETTLEMENT_INR');
  return postTransaction(c, {
    type: 'deposit',
    entries: [
      { accountId: cash, direction: 'debit', amount },
      { accountId: walletId, direction: 'credit', amount },
    ],
  });
}