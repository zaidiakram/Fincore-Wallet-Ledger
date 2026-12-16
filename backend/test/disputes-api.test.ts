import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { pool, withTransaction } from '../src/db';
import { app, bearer, createStaff, customerWithWallet, login } from './api-helpers';

const API = '/api/v1';

/** Puts INR 100 into the wallet (settlement -> wallet) and returns the ledger transaction id. */
async function depositInto(walletId: string): Promise<string> {
  return withTransaction(async (c) => {
    const cash = await c.query(`SELECT id FROM ledger_accounts WHERE code = 'SYS_SETTLEMENT_INR'`);
    const tx = await c.query(`INSERT INTO ledger_transactions (type, idempotency_key) VALUES ('deposit', $1) RETURNING id`, [
      `test:${randomUUID()}`,
    ]);
    await c.query(
      `INSERT INTO ledger_entries (transaction_id, account_id, currency, direction, amount)
       VALUES ($1, $2, 'INR', 'debit', 10000), ($1, $3, 'INR', 'credit', 10000)`,
      [tx.rows[0].id, cash.rows[0].id, walletId],
    );
    return tx.rows[0].id as string;
  });
}

/** A customer with a wallet and one transaction on it. */
async function customerWithTransaction() {
  const c = await customerWithWallet();
  return { ...c, transactionId: await depositInto(c.wallet.id) };
}

async function staffToken(role: 'support_agent' | 'finance_admin' | 'operations_analyst') {
  return (await login(await createStaff(role))).accessToken;
}

function openDispute(token: string, body: object) {
  return request(app).post(`${API}/disputes`).set(bearer(token)).send(body);
}

const REASON = 'I did not make this transaction';

describe('POST /disputes', () => {
  it('lets a customer dispute a transaction on their own wallet, and audits it', async () => {
    const c = await customerWithTransaction();
    const res = await openDispute(c.token, { walletId: c.wallet.id, transactionId: c.transactionId, reason: REASON });

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      status: 'open', walletId: c.wallet.id, transactionId: c.transactionId, reason: REASON, resolvedAt: null,
    });
    const audit = await pool.query(`SELECT 1 FROM audit_log WHERE action = 'dispute.opened' AND entity_id = $1`, [res.body.data.id]);
    expect(audit.rowCount).toBe(1);
  });

  it('allows only one open dispute per transaction', async () => {
    const c = await customerWithTransaction();
    const body = { walletId: c.wallet.id, transactionId: c.transactionId, reason: REASON };
    expect((await openDispute(c.token, body)).status).toBe(201);

    const again = await openDispute(c.token, body);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('DISPUTE_ALREADY_OPEN');
  });

  it('validates the input', async () => {
    const c = await customerWithTransaction();
    const tooShort = await openDispute(c.token, { walletId: c.wallet.id, transactionId: c.transactionId, reason: 'bad' });
    expect(tooShort.status).toBe(400);
    const badId = await openDispute(c.token, { walletId: 'not-a-uuid', transactionId: c.transactionId, reason: REASON });
    expect(badId.status).toBe(400);
  });

  it("cannot dispute another customer's wallet or a transaction that is not on the wallet", async () => {
    const alice = await customerWithTransaction();
    const bob = await customerWithTransaction();

    const otherWallet = await openDispute(bob.token, { walletId: alice.wallet.id, transactionId: alice.transactionId, reason: REASON });
    expect(otherWallet.status).toBe(404);

    const otherTx = await openDispute(bob.token, { walletId: bob.wallet.id, transactionId: alice.transactionId, reason: REASON });
    expect(otherTx.status).toBe(404);
  });

  it('staff cannot open a dispute', async () => {
    const c = await customerWithTransaction();
    const res = await openDispute(await staffToken('support_agent'), {
      walletId: c.wallet.id, transactionId: c.transactionId, reason: REASON,
    });
    expect(res.status).toBe(403);
  });
});
/** A customer with one open dispute. */
async function openedDispute() {
  const c = await customerWithTransaction();
  const res = await openDispute(c.token, { walletId: c.wallet.id, transactionId: c.transactionId, reason: REASON });
  return { ...c, disputeId: res.body.data.id as string };
}

function resolve(token: string, disputeId: string, body: object) {
  return request(app).post(`${API}/disputes/${disputeId}/resolve`).set(bearer(token)).send(body);
}

describe('reading disputes', () => {
  it('owner and staff can read a dispute; another customer gets 404', async () => {
    const d = await openedDispute();
    const stranger = await customerWithWallet();
    const url = `${API}/disputes/${d.disputeId}`;

    expect((await request(app).get(url).set(bearer(d.token))).status).toBe(200);
    expect((await request(app).get(url).set(bearer(await staffToken('operations_analyst')))).status).toBe(200);
    expect((await request(app).get(url).set(bearer(stranger.token))).status).toBe(404);
  });

  it('customers list only their own disputes, newest first, with a cursor', async () => {
    const c = await customerWithWallet();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const tx = await depositInto(c.wallet.id);
      const res = await openDispute(c.token, { walletId: c.wallet.id, transactionId: tx, reason: REASON });
      ids.push(res.body.data.id);
    }
    await openedDispute(); // someone else's dispute must not appear

    const page1 = await request(app).get(`${API}/disputes?limit=2`).set(bearer(c.token));
    expect(page1.status).toBe(200);
    expect(page1.body.data.items.map((d: { id: string }) => d.id)).toEqual([ids[2], ids[1]]);
    expect(page1.body.data.nextCursor).toBe(ids[1]);

    const page2 = await request(app).get(`${API}/disputes?limit=2&cursor=${page1.body.data.nextCursor}`).set(bearer(c.token));
    expect(page2.body.data.items.map((d: { id: string }) => d.id)).toEqual([ids[0]]);
    expect(page2.body.data.nextCursor).toBeNull();
  });

  it('staff can filter all disputes by status, and query values are validated', async () => {
    const d = await openedDispute();
    const staff = await staffToken('support_agent');

    const open = await request(app).get(`${API}/disputes?status=open&limit=100`).set(bearer(staff));
    expect(open.body.data.items.some((x: { id: string }) => x.id === d.disputeId)).toBe(true);
    expect(open.body.data.items.every((x: { status: string }) => x.status === 'open')).toBe(true);

    expect((await request(app).get(`${API}/disputes?status=lost`).set(bearer(staff))).status).toBe(400);
    expect((await request(app).get(`${API}/disputes?cursor=abc`).set(bearer(staff))).status).toBe(400);
  });
});

describe('POST /disputes/:id/resolve', () => {
  it('a support agent resolves it; no money moves, and it cannot be closed twice', async () => {
    const d = await openedDispute();
    const before = await pool.query(`SELECT posted_balance FROM account_available_balances WHERE account_id = $1`, [d.wallet.id]);
    const agent = await staffToken('support_agent');

    const res = await resolve(agent, d.disputeId, { outcome: 'resolved', note: 'Refund issued separately' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'resolved', resolutionNote: 'Refund issued separately' });
    expect(res.body.data.resolvedBy).toBeTruthy();

    const after = await pool.query(`SELECT posted_balance FROM account_available_balances WHERE account_id = $1`, [d.wallet.id]);
    expect(after.rows[0].posted_balance).toBe(before.rows[0].posted_balance);

    const again = await resolve(agent, d.disputeId, { outcome: 'rejected', note: 'Second try' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVALID_STATE');
  });

  it('a finance admin can reject it, and a new dispute can then be opened on the same transaction', async () => {
    const d = await openedDispute();
    const res = await resolve(await staffToken('finance_admin'), d.disputeId, { outcome: 'rejected', note: 'Transaction was valid' });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('rejected');

    const reopened = await openDispute(d.token, { walletId: d.wallet.id, transactionId: d.transactionId, reason: REASON });
    expect(reopened.status).toBe(201);
  });

  it('only a support agent or finance admin can close a dispute, and input is validated', async () => {
    const d = await openedDispute();
    expect((await resolve(d.token, d.disputeId, { outcome: 'resolved', note: 'ok ok' })).status).toBe(403);
    expect((await resolve(await staffToken('operations_analyst'), d.disputeId, { outcome: 'resolved', note: 'ok ok' })).status).toBe(403);

    const agent = await staffToken('support_agent');
    expect((await resolve(agent, d.disputeId, { outcome: 'won', note: 'ok ok' })).status).toBe(400);
    expect((await resolve(agent, d.disputeId, { outcome: 'resolved' })).status).toBe(400);
    expect((await resolve(agent, randomUUID(), { outcome: 'resolved', note: 'ok ok' })).status).toBe(404);
  });
});

describe('disputes database guards', () => {
  it('blocks reopening, closing without details, and deleting, even from direct SQL', async () => {
    const d = await openedDispute();
    await expect(pool.query(`UPDATE disputes SET status = 'resolved' WHERE id = $1`, [d.disputeId])).rejects.toMatchObject({
      code: '23514',
    });

    await resolve(await staffToken('support_agent'), d.disputeId, { outcome: 'resolved', note: 'Done' });
    await expect(
      pool.query(`UPDATE disputes SET status = 'open', resolution_note = NULL, resolved_by = NULL, resolved_at = NULL WHERE id = $1`, [
        d.disputeId,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(pool.query(`DELETE FROM disputes WHERE id = $1`, [d.disputeId])).rejects.toMatchObject({ code: '42501' });
  });
});