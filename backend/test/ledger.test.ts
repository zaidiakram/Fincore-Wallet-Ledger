import { afterAll, describe, expect, it } from 'vitest';
import {
  balanceOf, checkConstraints, createWallet, deposit, inTx, pool, postTransaction, systemAccount,
} from './helpers';

afterAll(() => pool.end());

describe('success paths', () => {
  it('posts a balanced deposit and updates balances', async () => {
    await inTx(async (c) => {
      const wallet = await createWallet(c);
      const cash = await systemAccount(c, 'SYS_SETTLEMENT_INR');
      const cashBefore = BigInt((await balanceOf(c, cash)).posted_balance);
      await deposit(c, wallet, '10000');
      await checkConstraints(c);
      expect((await balanceOf(c, wallet)).posted_balance).toBe('10000');
      expect(BigInt((await balanceOf(c, cash)).posted_balance) - cashBefore).toBe(10000n);
    });
  });

  it('moves funds between two wallets', async () => {
    await inTx(async (c) => {
      const a = await createWallet(c);
      const b = await createWallet(c);
      await deposit(c, a, '5000');
      await postTransaction(c, {
        type: 'transfer',
        entries: [
          { accountId: a, direction: 'debit', amount: '1500' },
          { accountId: b, direction: 'credit', amount: '1500' },
        ],
      });
      await checkConstraints(c);
      expect((await balanceOf(c, a)).posted_balance).toBe('3500');
      expect((await balanceOf(c, b)).posted_balance).toBe('1500');
    });
  });

  it('reverses a transaction with a new linked reversal', async () => {
    await inTx(async (c) => {
      const wallet = await createWallet(c);
      const cash = await systemAccount(c, 'SYS_SETTLEMENT_INR');
      const original = await deposit(c, wallet, '700');
      await postTransaction(c, {
        type: 'reversal',
        reversesId: original,
        entries: [
          { accountId: wallet, direction: 'debit', amount: '700' },
          { accountId: cash, direction: 'credit', amount: '700' },
        ],
      });
      await checkConstraints(c);
      expect((await balanceOf(c, wallet)).posted_balance).toBe('0');
    });
  });
});

describe('invalid input and failure paths', () => {
  it('rejects an unbalanced transaction', async () => {
    await inTx(async (c) => {
      const wallet = await createWallet(c);
      const cash = await systemAccount(c, 'SYS_SETTLEMENT_INR');
      await postTransaction(c, {
        type: 'deposit',
        entries: [
          { accountId: cash, direction: 'debit', amount: '100' },
          { accountId: wallet, direction: 'credit', amount: '90' },
        ],
      });
      await expect(checkConstraints(c)).rejects.toThrow(/not balanced/);
    });
  });

  it('rejects a single-entry transaction', async () => {
    await inTx(async (c) => {
      const cash = await systemAccount(c, 'SYS_SETTLEMENT_INR');
      await postTransaction(c, {
        type: 'adjustment',
        entries: [{ accountId: cash, direction: 'debit', amount: '100' }],
      });
      await expect(checkConstraints(c)).rejects.toThrow(/at least 2 entries/);
    });
  });

  it('rejects a transaction with no entries', async () => {
    await inTx(async (c) => {
      await postTransaction(c, { type: 'adjustment', entries: [] });
      await expect(checkConstraints(c)).rejects.toThrow(/at least 2 entries/);
    });
  });

  it('rejects zero and negative amounts', async () => {
    for (const amount of ['0', '-5']) {
      await inTx(async (c) => {
        const wallet = await createWallet(c);
        await expect(deposit(c, wallet, amount)).rejects.toMatchObject({ code: '23514' });
      });
    }
  });

  it('rejects an entry whose currency does not match the account', async () => {
    await inTx(async (c) => {
      const wallet = await createWallet(c);
      const cash = await systemAccount(c, 'SYS_SETTLEMENT_INR');
      await expect(
        postTransaction(c, {
          type: 'deposit',
          entries: [
            { accountId: cash, direction: 'debit', amount: '100', currency: 'USD' },
            { accountId: wallet, direction: 'credit', amount: '100', currency: 'USD' },
          ],
        }),
      ).rejects.toMatchObject({ code: '23503' });
    });
  });

  it('rejects an entry for a non-existent account', async () => {
    await inTx(async (c) => {
      const cash = await systemAccount(c, 'SYS_SETTLEMENT_INR');
      await expect(
        postTransaction(c, {
          type: 'deposit',
          entries: [
            { accountId: cash, direction: 'debit', amount: '100' },
            { accountId: '00000000-0000-0000-0000-000000000000', direction: 'credit', amount: '100' },
          ],
        }),
      ).rejects.toMatchObject({ code: '23503' });
    });
  });

  it('prevents a customer wallet from going negative', async () => {
    await inTx(async (c) => {
      const a = await createWallet(c);
      const b = await createWallet(c);
      await postTransaction(c, {
        type: 'transfer',
        entries: [
          { accountId: a, direction: 'debit', amount: '100' },
          { accountId: b, direction: 'credit', amount: '100' },
        ],
      });
      await expect(checkConstraints(c)).rejects.toThrow(/negative/);
    });
  });

  it('requires a reversal to reference the original transaction', async () => {
    await inTx(async (c) => {
      const wallet = await createWallet(c);
      const cash = await systemAccount(c, 'SYS_SETTLEMENT_INR');
      await expect(
        postTransaction(c, {
          type: 'reversal',
          entries: [
            { accountId: wallet, direction: 'debit', amount: '1' },
            { accountId: cash, direction: 'credit', amount: '1' },
          ],
        }),
      ).rejects.toMatchObject({ code: '23514' });
    });
  });
});
describe('holds', () => {
  it('reduces available balance while active and restores it when released', async () => {
    await inTx(async (c) => {
      const wallet = await createWallet(c);
      await deposit(c, wallet, '10000');
      const { rows } = await c.query(
        `INSERT INTO holds (account_id, currency, amount, reason)
         VALUES ($1, 'INR', 3000, 'pending transfer') RETURNING id`,
        [wallet],
      );
      expect(await balanceOf(c, wallet)).toMatchObject({
        posted_balance: '10000', held_amount: '3000', available_balance: '7000',
      });
      await c.query(`UPDATE holds SET status = 'released', resolved_at = now() WHERE id = $1`, [rows[0].id]);
      await checkConstraints(c);
      expect((await balanceOf(c, wallet)).available_balance).toBe('10000');
    });
  });

  it('does not allow a resolved hold to change again', async () => {
    await inTx(async (c) => {
      const wallet = await createWallet(c);
      const { rows } = await c.query(
        `INSERT INTO holds (account_id, currency, amount, reason, status, resolved_at)
         VALUES ($1, 'INR', 100, 'test', 'released', now()) RETURNING id`,
        [wallet],
      );
      await expect(
        c.query(`UPDATE holds SET status = 'expired' WHERE id = $1`, [rows[0].id]),
      ).rejects.toMatchObject({ code: '23514' });
    });
  });

  it('does not allow the hold amount to be edited', async () => {
    await inTx(async (c) => {
      const wallet = await createWallet(c);
      const { rows } = await c.query(
        `INSERT INTO holds (account_id, currency, amount, reason) VALUES ($1, 'INR', 100, 'test') RETURNING id`,
        [wallet],
      );
      await expect(
        c.query(`UPDATE holds SET amount = 1 WHERE id = $1`, [rows[0].id]),
      ).rejects.toMatchObject({ code: '23514' });
    });
  });
});

describe('settlements', () => {
  const insert = `INSERT INTO settlements (provider, provider_settlement_id, currency, gross_amount, fee_amount, net_amount)
                  VALUES ($1, $2, 'INR', $3, $4, $5)`;

  it('rejects a duplicate provider settlement event', async () => {
    await inTx(async (c) => {
      await c.query(insert, ['sandbox', 'stl_001', 1000, 20, 980]);
      await expect(c.query(insert, ['sandbox', 'stl_001', 1000, 20, 980])).rejects.toMatchObject({
        code: '23505',
      });
    });
  });

  it('rejects net amount that is not gross minus fee', async () => {
    await inTx(async (c) => {
      await expect(c.query(insert, ['sandbox', 'stl_002', 1000, 20, 999])).rejects.toMatchObject({
        code: '23514',
      });
    });
  });

  it('cannot be marked settled without a ledger transaction', async () => {
    await inTx(async (c) => {
      await c.query(insert, ['sandbox', 'stl_003', 1000, 0, 1000]);
      await expect(
        c.query(`UPDATE settlements SET status = 'settled', settled_at = now() WHERE provider_settlement_id = 'stl_003'`),
      ).rejects.toMatchObject({ code: '23514' });
    });
  });
});

describe('audit log', () => {
  it('is append-only', async () => {
    await inTx(async (c) => {
      const { rows } = await c.query(
        `INSERT INTO audit_log (actor_type, action, entity_type, entity_id)
         VALUES ('system', 'ledger.test', 'ledger_transaction', 'x') RETURNING id`,
      );
      await expect(
        c.query(`UPDATE audit_log SET action = 'tampered' WHERE id = $1`, [rows[0].id]),
      ).rejects.toMatchObject({ code: '42501' });
    });
  });

  it('requires an actor id for non-system actors', async () => {
    await inTx(async (c) => {
      await expect(
        c.query(`INSERT INTO audit_log (actor_type, action, entity_type, entity_id) VALUES ('staff', 'x', 'y', 'z')`),
      ).rejects.toMatchObject({ code: '23514' });
    });
  });
});

describe('immutability', () => {
  it('blocks UPDATE and DELETE on ledger entries', async () => {
    await inTx(async (c) => {
      const wallet = await createWallet(c);
      const txId = await deposit(c, wallet, '100');
      await c.query('SAVEPOINT s');
      await expect(
        c.query('UPDATE ledger_entries SET amount = 999 WHERE transaction_id = $1', [txId]),
      ).rejects.toMatchObject({ code: '42501' });
      await c.query('ROLLBACK TO SAVEPOINT s');
      await expect(
        c.query('DELETE FROM ledger_entries WHERE transaction_id = $1', [txId]),
      ).rejects.toMatchObject({ code: '42501' });
    });
  });

  it('blocks UPDATE on ledger transactions', async () => {
    await inTx(async (c) => {
      const wallet = await createWallet(c);
      const txId = await deposit(c, wallet, '100');
      await expect(
        c.query("UPDATE ledger_transactions SET description = 'edited' WHERE id = $1", [txId]),
      ).rejects.toMatchObject({ code: '42501' });
    });
  });

  it('rejects adding entries to an already committed transaction', async () => {
    const c = await pool.connect();
    let txId = '';
    let cash = '';
    try {
      await c.query('BEGIN');
      const wallet = await createWallet(c);
      cash = await systemAccount(c, 'SYS_SETTLEMENT_INR');
      txId = await deposit(c, wallet, '100');
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    await inTx(async (c2) => {
      await expect(
        c2.query(
          "INSERT INTO ledger_entries (transaction_id, account_id, currency, direction, amount) VALUES ($1, $2, 'INR', 'debit', 1)",
          [txId, cash],
        ),
      ).rejects.toMatchObject({ code: '23514' });
    });
  });
});

describe('duplicates and boundaries', () => {
  it('rejects a duplicate idempotency key', async () => {
    await inTx(async (c) => {
      const wallet = await createWallet(c);
      const cash = await systemAccount(c, 'SYS_SETTLEMENT_INR');
      const entries = [
        { accountId: cash, direction: 'debit' as const, amount: '100' },
        { accountId: wallet, direction: 'credit' as const, amount: '100' },
      ];
      await postTransaction(c, { type: 'deposit', entries, idempotencyKey: 'dup-key-12345' });
      await expect(
        postTransaction(c, { type: 'deposit', entries, idempotencyKey: 'dup-key-12345' }),
      ).rejects.toMatchObject({ code: '23505' });
    });
  });

  it('allows only one reversal per transaction', async () => {
    await inTx(async (c) => {
      const wallet = await createWallet(c);
      const cash = await systemAccount(c, 'SYS_SETTLEMENT_INR');
      const original = await deposit(c, wallet, '100');
      const reversal = {
        type: 'reversal',
        reversesId: original,
        entries: [
          { accountId: wallet, direction: 'debit' as const, amount: '100' },
          { accountId: cash, direction: 'credit' as const, amount: '100' },
        ],
      };
      await postTransaction(c, reversal);
      await expect(postTransaction(c, reversal)).rejects.toMatchObject({ code: '23505' });
    });
  });

  it('keeps the maximum BIGINT amount exact', async () => {
    await inTx(async (c) => {
      const wallet = await createWallet(c);
      await deposit(c, wallet, '9223372036854775807');
      await checkConstraints(c);
      expect((await balanceOf(c, wallet)).posted_balance).toBe('9223372036854775807');
    });
  });

  it('rejects an amount beyond BIGINT range', async () => {
    await inTx(async (c) => {
      const wallet = await createWallet(c);
      await expect(deposit(c, wallet, '9223372036854775808')).rejects.toMatchObject({ code: '22003' });
    });
  });
});