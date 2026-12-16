import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { pool, withTransaction } from '../src/db';
import { app, bearer, createStaff, customerWithWallet, login } from './api-helpers';

const API = '/api/v1';

/** Calendar day in India, offset by whole days (0 = today). */
const indiaDay = (offsetDays = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + offsetDays * 86_400_000));

/** Moves money between the settlement account and the wallet through the ledger. */
async function move(walletId: string, direction: 'credit' | 'debit', amount: number, description: string) {
  await withTransaction(async (c) => {
    const cash = await c.query(`SELECT id FROM ledger_accounts WHERE code = 'SYS_SETTLEMENT_INR'`);
    const tx = await c.query(
      `INSERT INTO ledger_transactions (type, idempotency_key, description) VALUES ($1, $2, $3) RETURNING id`,
      [direction === 'credit' ? 'deposit' : 'adjustment', `test:${randomUUID()}`, description],
    );
    const [debit, credit] = direction === 'credit' ? [cash.rows[0].id, walletId] : [walletId, cash.rows[0].id];
    await c.query(
      `INSERT INTO ledger_entries (transaction_id, account_id, currency, direction, amount)
       VALUES ($1, $2, 'INR', 'debit', $4), ($1, $3, 'INR', 'credit', $4)`,
      [tx.rows[0].id, debit, credit, amount],
    );
  });
}

function statement(token: string | null, walletId: string, from: string, to: string) {
  const req = request(app).get(`${API}/wallets/${walletId}/statement`).query({ from, to });
  return token ? req.set(bearer(token)) : req;
}

describe('GET /wallets/:walletId/statement', () => {
  it("lists the period's entries with a running balance and totals that match the ledger", async () => {
    const c = await customerWithWallet();
    await move(c.wallet.id, 'credit', 10000, 'Top-up');
    await move(c.wallet.id, 'debit', 3000, 'Fee');
    const today = indiaDay(0);

    const res = await statement(c.token, c.wallet.id, today, today);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      walletId: c.wallet.id,
      currency: 'INR',
      period: { from: today, to: today, timezone: 'Asia/Kolkata' },
      openingBalance: '0',
      totalCredits: '10000',
      totalDebits: '3000',
      closingBalance: '7000',
    });
    expect(
      res.body.data.entries.map((e: { direction: string; amount: string; balanceAfter: string; description: string }) => [
        e.direction, e.amount, e.balanceAfter, e.description,
      ]),
    ).toEqual([
      ['credit', '10000', '10000', 'Top-up'],
      ['debit', '3000', '7000', 'Fee'],
    ]);

    // The statement agrees with the ledger's own balance.
    const { rows } = await pool.query(`SELECT posted_balance FROM account_available_balances WHERE account_id = $1`, [c.wallet.id]);
    expect(res.body.data.closingBalance).toBe(rows[0].posted_balance);
  });

  it('carries everything before the period into the opening balance', async () => {
    const c = await customerWithWallet();
    await move(c.wallet.id, 'credit', 5000, 'Top-up');

    const tomorrow = await statement(c.token, c.wallet.id, indiaDay(1), indiaDay(1));
    expect(tomorrow.body.data).toMatchObject({ openingBalance: '5000', closingBalance: '5000', entries: [] });

    const yesterday = await statement(c.token, c.wallet.id, indiaDay(-1), indiaDay(-1));
    expect(yesterday.body.data).toMatchObject({ openingBalance: '0', closingBalance: '0', entries: [] });
  });

  it('owner and staff can read it; another customer gets 404; login is required', async () => {
    const c = await customerWithWallet();
    const stranger = await customerWithWallet();
    const staff = (await login(await createStaff('operations_analyst'))).accessToken;
    const today = indiaDay(0);

    expect((await statement(c.token, c.wallet.id, today, today)).status).toBe(200);
    expect((await statement(staff, c.wallet.id, today, today)).status).toBe(200);
    expect((await statement(stranger.token, c.wallet.id, today, today)).status).toBe(404);
    expect((await statement(null, c.wallet.id, today, today)).status).toBe(401);
    expect((await statement(c.token, randomUUID(), today, today)).status).toBe(404);
  });

  it('validates the period', async () => {
    const c = await customerWithWallet();
    const bad: Array<[string, string]> = [
      ['2026-12-1', '2026-12-31'], // wrong format
      ['2026-02-30', '2026-03-01'], // not a real day
      ['2026-12-31', '2026-12-01'], // from after to
      ['2025-01-01', '2026-01-02'], // 367 days
    ];
    for (const [from, to] of bad) {
      expect((await statement(c.token, c.wallet.id, from, to)).status, `${from}..${to}`).toBe(400);
    }
    expect((await request(app).get(`${API}/wallets/${c.wallet.id}/statement`).query({ from: '2026-12-01' }).set(bearer(c.token))).status).toBe(400);
    expect((await statement(c.token, 'not-a-uuid', '2026-12-01', '2026-12-31')).status).toBe(400);
  });
});
describe('statement CSV export', () => {
  it('downloads the statement as CSV in INR, with spreadsheet formulas neutralised', async () => {
    const c = await customerWithWallet();
    await move(c.wallet.id, 'credit', 10000, 'Top-up');
    await move(c.wallet.id, 'debit', 3000, '=HYPERLINK("http://evil.example")');
    const today = indiaDay(0);

    const res = await request(app)
      .get(`${API}/wallets/${c.wallet.id}/statement`)
      .query({ from: today, to: today, format: 'csv' })
      .set(bearer(c.token));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toContain(`statement-${today}-to-${today}.csv`);

    const lines = res.text.replace(/^\uFEFF/, '').trim().split('\r\n');
    expect(lines[0]).toBe('"date","type","description","direction","amount_inr","balance_after_inr","transaction_id"');
    expect(lines[1]).toContain('"opening_balance","","","","0.00"');
    expect(lines[2]).toContain('"Top-up","credit","100.00","100.00"');
    expect(lines[3]).toContain(`"'=HYPERLINK(""http://evil.example"")","debit","30.00","70.00"`);
    expect(lines[4]).toContain('"closing_balance","","","","70.00"');
  });

  it('rejects an unknown export format', async () => {
    const c = await customerWithWallet();
    const res = await request(app)
      .get(`${API}/wallets/${c.wallet.id}/statement`)
      .query({ from: indiaDay(0), to: indiaDay(0), format: 'pdf' })
      .set(bearer(c.token));
    expect(res.status).toBe(400);
  });
});