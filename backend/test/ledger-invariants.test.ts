import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { pool, withTransaction } from '../src/db';
import { checkLedger } from '../src/ledger-check';
import { customerWithWallet } from './api-helpers';

describe('ledger balance invariant', () => {
  it('debits equal credits in every currency and every transaction', async () => {
    const result = await checkLedger(pool);
    expect(result.unbalancedTransactions).toEqual([]);
    expect(result.balanced).toBe(true);
  });

  it('an unbalanced transaction is refused at COMMIT, so the ledger stays balanced', async () => {
    const { wallet } = await customerWithWallet();
    const attempt = withTransaction(async (c) => {
      const cash = await c.query(`SELECT id FROM ledger_accounts WHERE code = 'SYS_SETTLEMENT_INR'`);
      const tx = await c.query(`INSERT INTO ledger_transactions (type, idempotency_key) VALUES ('deposit', $1) RETURNING id`, [
        `test:${randomUUID()}`,
      ]);
      // Debit 100.00 but credit only 99.00
      await c.query(
        `INSERT INTO ledger_entries (transaction_id, account_id, currency, direction, amount)
         VALUES ($1, $2, 'INR', 'debit', 10000), ($1, $3, 'INR', 'credit', 9900)`,
        [tx.rows[0].id, cash.rows[0].id, wallet.id],
      );
    });
    await expect(attempt).rejects.toThrow();
    expect((await checkLedger(pool)).balanced).toBe(true);
  });
});