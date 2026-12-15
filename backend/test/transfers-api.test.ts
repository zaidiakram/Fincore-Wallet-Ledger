import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db';
import { app, bearer, createStaff, customerWithWallet, login, PASSWORD } from './api-helpers';
import { deposit, pool as ledgerPool } from './helpers';

const API = '/api/v1';

afterAll(async () => {
  await pool.end();
  await ledgerPool.end();
});

// ---------- helpers ----------
type Customer = Awaited<ReturnType<typeof customerWithWallet>>;
type Actor = { token: string; walletId: string; beneficiaryId: string; stepUpToken: string };

async function committed<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await ledgerPool.connect();
  try {
    await c.query('BEGIN');
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally {
    c.release();
  }
}

const fund = (walletId: string, amount: string) => committed((c) => deposit(c, walletId, amount));

async function stepUp(token: string): Promise<string> {
  const res = await request(app).post(`${API}/auth/reauth`).set(bearer(token)).send({ password: PASSWORD });
  return res.body.data.stepUpToken;
}

async function addBeneficiary(owner: Customer, payee: Customer): Promise<string> {
  const res = await request(app)
    .post(`${API}/customers/${owner.user.customerId}/beneficiaries`)
    .set(bearer(owner.token))
    .send({ accountNumber: payee.wallet.accountNumber, nickname: 'Payee' });
  return res.body.data.id;
}

/** A customer ready to send money to `payee`. */
async function actor(owner: Customer, payee: Customer): Promise<Actor> {
  return {
    token: owner.token,
    walletId: owner.wallet.id,
    beneficiaryId: await addBeneficiary(owner, payee),
    stepUpToken: await stepUp(owner.token),
  };
}

/** Sender (funded) + recipient, with the recipient saved as the sender's beneficiary. */
async function setup(amount = '10000') {
  const sender = await customerWithWallet();
  const recipient = await customerWithWallet();
  if (amount !== '0') await fund(sender.wallet.id, amount);
  return { sender, recipient, a: await actor(sender, recipient) };
}

function transfer(a: Actor, amount: unknown, key: string = randomUUID(), extra: Record<string, unknown> = {}) {
  return request(app)
    .post(`${API}/transfers`)
    .set(bearer(a.token))
    .set('X-Step-Up-Token', a.stepUpToken)
    .set('Idempotency-Key', key)
    .send({ fromWalletId: a.walletId, beneficiaryId: a.beneficiaryId, amount, ...extra });
}

async function posted(c: Customer): Promise<string> {
  const res = await request(app).get(`${API}/wallets/${c.wallet.id}`).set(bearer(c.token));
  return res.body.data.balance.posted;
}

// ---------------------------------------------------------------
describe('sending money', () => {
  it('moves money atomically between two wallets', async () => {
    const s = await setup('10000');
    const res = await transfer(s.a, '2500');
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ status: 'completed', amount: '2500', simulated: true });

    expect(await posted(s.sender)).toBe('7500');
    expect(await posted(s.recipient)).toBe('2500');

    const history = await request(app).get(`${API}/wallets/${s.sender.wallet.id}/transactions`).set(bearer(s.sender.token));
    expect(history.body.data.items[0]).toMatchObject({ type: 'transfer', direction: 'debit', amount: '2500' });
  });

  it('records a failed transfer when the balance is too low', async () => {
    const s = await setup('1000');
    const res = await transfer(s.a, '5000');
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INSUFFICIENT_FUNDS');

    const id = res.body.error.details.transferId;
    const saved = await request(app).get(`${API}/transfers/${id}`).set(bearer(s.sender.token));
    expect(saved.body.data).toMatchObject({ status: 'failed', failureReason: 'insufficient_funds' });
    expect(await posted(s.sender)).toBe('1000');
    expect(await posted(s.recipient)).toBe('0');
  });

  it('treats held funds as unavailable', async () => {
    const s = await setup('5000');
    await committed((c) =>
      c.query(`INSERT INTO holds (account_id, currency, amount, reason) VALUES ($1, 'INR', 4000, 'card hold')`, [s.sender.wallet.id]),
    );
    expect((await transfer(s.a, '2000')).status).toBe(422);
    expect((await transfer(s.a, '1000')).status).toBe(201);
  });

  it('validates amounts and description', async () => {
    const s = await setup('10000');
    for (const amount of ['0', '-5', '10.50', 'abc', '1000000001', 500]) {
      expect((await transfer(s.a, amount)).status).toBe(400);
    }
    expect((await transfer(s.a, '100', randomUUID(), { description: 'x'.repeat(141) })).status).toBe(400);
  });

  it("only allows the sender's own wallet and own active beneficiaries", async () => {
    const s = await setup('10000');
    const stranger = await customerWithWallet();

    const wrongWallet = await transfer({ ...s.a, walletId: stranger.wallet.id }, '100');
    expect(wrongWallet.status).toBe(404);

    const unknownBeneficiary = await transfer({ ...s.a, beneficiaryId: randomUUID() }, '100');
    expect(unknownBeneficiary.status).toBe(404);

    await request(app)
      .delete(`${API}/customers/${s.sender.user.customerId}/beneficiaries/${s.a.beneficiaryId}`)
      .set(bearer(s.sender.token));
    expect((await transfer(s.a, '100')).status).toBe(404);
  });

  it('lets only the sender and staff view a transfer', async () => {
    const s = await setup('10000');
    const id = (await transfer(s.a, '100')).body.data.id;
    const stranger = await customerWithWallet();
    const staff = await login(await createStaff('support_agent'));

    expect((await request(app).get(`${API}/transfers/${id}`).set(bearer(s.sender.token))).status).toBe(200);
    expect((await request(app).get(`${API}/transfers/${id}`).set(bearer(stranger.token))).status).toBe(404);
    expect((await request(app).get(`${API}/transfers/${id}`).set(bearer(staff.accessToken))).status).toBe(200);
  });
});

// ---------------------------------------------------------------
describe('confirmation and idempotency', () => {
  it('requires step-up confirmation, an idempotency key and a customer role', async () => {
    const s = await setup('10000');

    const noStepUp = await transfer({ ...s.a, stepUpToken: '' }, '100');
    expect(noStepUp.status).toBe(403);
    expect(noStepUp.body.error.code).toBe('STEP_UP_REQUIRED');

    const noKey = await request(app).post(`${API}/transfers`)
      .set(bearer(s.a.token)).set('X-Step-Up-Token', s.a.stepUpToken)
      .send({ fromWalletId: s.a.walletId, beneficiaryId: s.a.beneficiaryId, amount: '100' });
    expect(noKey.status).toBe(400);
    expect(noKey.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    const staff = await login(await createStaff('support_agent'));
    const byStaff = await request(app).post(`${API}/transfers`).set(bearer(staff.accessToken))
      .set('Idempotency-Key', randomUUID()).send({});
    expect(byStaff.status).toBe(403);
  });

  it('replays the same response for a retried request and moves money only once', async () => {
    const s = await setup('10000');
    const key = randomUUID();
    const first = await transfer(s.a, '1000', key);
    const retry = await transfer(s.a, '1000', key);

    expect(first.status).toBe(201);
    expect(retry.status).toBe(201);
    expect(retry.body.data.id).toBe(first.body.data.id);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(await posted(s.sender)).toBe('9000');
  });

  it('rejects reusing a key for a different request', async () => {
    const s = await setup('10000');
    const key = randomUUID();
    expect((await transfer(s.a, '1000', key)).status).toBe(201);
    const reuse = await transfer(s.a, '2000', key);
    expect(reuse.status).toBe(422);
    expect(reuse.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('replays a failed result as well', async () => {
    const s = await setup('100');
    const key = randomUUID();
    const first = await transfer(s.a, '500', key);
    const retry = await transfer(s.a, '500', key);
    expect(first.status).toBe(422);
    expect(retry.status).toBe(422);
    expect(retry.body.error.details.transferId).toBe(first.body.error.details.transferId);
  });
});

// ---------------------------------------------------------------
describe('concurrency', () => {
  it('serializes concurrent transfers so money is never overspent', async () => {
    const s = await setup('1000');
    const results = await Promise.all(Array.from({ length: 5 }, () => transfer(s.a, '300')));
    const statuses = results.map((r) => r.status).sort();

    expect(statuses).toEqual([201, 201, 201, 422, 422]);
    expect(await posted(s.sender)).toBe('100');
    expect(await posted(s.recipient)).toBe('900');
  });

  it('executes concurrent retries with the same key exactly once', async () => {
    const s = await setup('1000');
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 5 }, () => transfer(s.a, '300', key)));

    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(new Set(results.map((r) => r.body.data.id)).size).toBe(1);
    expect(await posted(s.sender)).toBe('700');
  });

  it('handles transfers in both directions at the same time without deadlock', async () => {
    const s = await setup('5000');
    await fund(s.recipient.wallet.id, '5000');
    const back = await actor(s.recipient, s.sender);

    const results = await Promise.all([
      transfer(s.a, '100'), transfer(back, '100'),
      transfer(s.a, '100'), transfer(back, '100'),
      transfer(s.a, '100'), transfer(back, '100'),
    ]);
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(await posted(s.sender)).toBe('5000');
    expect(await posted(s.recipient)).toBe('5000');
  });
});

// ---------------------------------------------------------------
describe('reversal', () => {
  async function financeAdmin() {
    const tokens = await login(await createStaff('finance_admin'));
    return { token: tokens.accessToken, stepUpToken: await stepUp(tokens.accessToken) };
  }
  const reverse = (id: string, admin: { token: string; stepUpToken: string }) =>
    request(app).post(`${API}/transfers/${id}/reverse`)
      .set(bearer(admin.token)).set('X-Step-Up-Token', admin.stepUpToken)
      .send({ reason: 'Customer reported an error' });

  it('lets a finance admin reverse a completed transfer exactly once', async () => {
    const s = await setup('10000');
    const id = (await transfer(s.a, '3000')).body.data.id;
    const admin = await financeAdmin();

    const res = await reverse(id, admin);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('reversed');
    expect(await posted(s.sender)).toBe('10000');
    expect(await posted(s.recipient)).toBe('0');

    const again = await reverse(id, admin);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVALID_STATE');

    const history = await request(app).get(`${API}/wallets/${s.sender.wallet.id}/transactions?type=transfer`).set(bearer(s.sender.token));
    expect(history.body.data.items[0].status).toBe('reversed');
  });

  it('blocks customers and requires step-up for admins', async () => {
    const s = await setup('10000');
    const id = (await transfer(s.a, '100')).body.data.id;

    const byCustomer = await request(app).post(`${API}/transfers/${id}/reverse`)
      .set(bearer(s.sender.token)).set('X-Step-Up-Token', s.a.stepUpToken).send({ reason: 'Please undo' });
    expect(byCustomer.status).toBe(403);

    const admin = await financeAdmin();
    const noStepUp = await request(app).post(`${API}/transfers/${id}/reverse`)
      .set(bearer(admin.token)).send({ reason: 'No confirmation' });
    expect(noStepUp.status).toBe(403);
    expect(noStepUp.body.error.code).toBe('STEP_UP_REQUIRED');
  });

  it('refuses a reversal if the recipient has already spent the money', async () => {
    const s = await setup('10000');
    const id = (await transfer(s.a, '3000')).body.data.id;

    const back = await actor(s.recipient, s.sender);
    expect((await transfer(back, '2500')).status).toBe(201); // recipient spends most of it

    const res = await reverse(id, await financeAdmin());
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('REVERSAL_INSUFFICIENT_FUNDS');

    const still = await request(app).get(`${API}/transfers/${id}`).set(bearer(s.sender.token));
    expect(still.body.data.status).toBe('completed');
  });
});

// ---------------------------------------------------------------
describe('database guards', () => {
  it('rejects invalid transfer state changes even from direct SQL', async () => {
    const s = await setup('100');
    const failedId = (await transfer(s.a, '500')).body.error.details.transferId;
    const completedId = (await transfer(s.a, '50')).body.data.id;

    await expect(pool.query(`UPDATE transfers SET status = 'completed' WHERE id = $1`, [failedId]))
      .rejects.toMatchObject({ code: '23514' });
    await expect(pool.query(`UPDATE transfers SET status = 'failed', failure_reason = 'x' WHERE id = $1`, [completedId]))
      .rejects.toMatchObject({ code: '23514' });
    await expect(pool.query(`DELETE FROM transfers WHERE id = $1`, [completedId]))
      .rejects.toMatchObject({ code: '42501' });
  });
});