import type pg from 'pg';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db';
import { app, bearer, createStaff, customerWithWallet, login, registerCustomer } from './api-helpers';
import { deposit, pool as ledgerPool, postTransaction, systemAccount } from './helpers';

const API = '/api/v1';

afterAll(async () => {
  await pool.end();
  await ledgerPool.end();
});

/** Runs ledger postings in a COMMITTED transaction so the API can see them. */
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

// ---------------------------------------------------------------
describe('customer profile', () => {
  it('lets a customer read only their own profile', async () => {
    const a = await customerWithWallet();
    const b = await registerCustomer();

    const own = await request(app).get(`${API}/customers/${a.user.customerId}`).set(bearer(a.token));
    expect(own.status).toBe(200);
    expect(own.body.data.id).toBe(a.user.customerId);

    const other = await request(app).get(`${API}/customers/${b.user.customerId}`).set(bearer(a.token));
    expect(other.status).toBe(404);
  });

  it('lets staff read any customer profile', async () => {
    const a = await registerCustomer();
    const staff = await login(await createStaff('support_agent'));
    const res = await request(app).get(`${API}/customers/${a.user.customerId}`).set(bearer(staff.accessToken));
    expect(res.status).toBe(200);
  });

  it('validates ids and requires login', async () => {
    const a = await customerWithWallet();
    const bad = await request(app).get(`${API}/customers/not-a-uuid`).set(bearer(a.token));
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');

    const anonymous = await request(app).get(`${API}/customers/${a.user.customerId}`);
    expect(anonymous.status).toBe(401);
  });
});

// ---------------------------------------------------------------
describe('wallets', () => {
  it('creates one INR wallet per customer, labelled as simulated', async () => {
    const a = await customerWithWallet();
    expect(a.wallet.accountNumber).toMatch(/^FC\d{10}$/);

    const w = await request(app).get(`${API}/wallets/${a.wallet.id}`).set(bearer(a.token));
    expect(w.status).toBe(200);
    expect(w.body.data.balance).toEqual({ posted: '0', held: '0', available: '0' });
    expect(w.body.data.simulated).toBe(true);

    const dup = await request(app)
      .post(`${API}/customers/${a.user.customerId}/wallets`).set(bearer(a.token)).send({ currency: 'INR' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('WALLET_EXISTS');
  });

  it('rejects unsupported currencies', async () => {
    const { email, user } = await registerCustomer();
    const tokens = await login(email);
    const res = await request(app)
      .post(`${API}/customers/${user.customerId}/wallets`).set(bearer(tokens.accessToken)).send({ currency: 'USD' });
    expect(res.status).toBe(400);
  });

  it('does not let staff or other customers create wallets', async () => {
    const a = await registerCustomer();
    const staff = await login(await createStaff('platform_admin'));
    const byStaff = await request(app)
      .post(`${API}/customers/${a.user.customerId}/wallets`).set(bearer(staff.accessToken)).send({});
    expect(byStaff.status).toBe(403);

    const other = await customerWithWallet();
    const byOther = await request(app)
      .post(`${API}/customers/${a.user.customerId}/wallets`).set(bearer(other.token)).send({});
    expect(byOther.status).toBe(404);
  });

  it('shows balances from the ledger and hides wallets from other customers', async () => {
    const a = await customerWithWallet();
    const b = await customerWithWallet();
    await committed((c) => deposit(c, a.wallet.id, '5000'));

    const own = await request(app).get(`${API}/wallets/${a.wallet.id}`).set(bearer(a.token));
    expect(own.body.data.balance).toEqual({ posted: '5000', held: '0', available: '5000' });

    const list = await request(app).get(`${API}/customers/${a.user.customerId}/wallets`).set(bearer(a.token));
    expect(list.body.data).toHaveLength(1);

    const peek = await request(app).get(`${API}/wallets/${a.wallet.id}`).set(bearer(b.token));
    expect(peek.status).toBe(404);
  });
});

// ---------------------------------------------------------------
describe('transaction history', () => {
  it('lists newest first, shows reversed status and paginates with a cursor', async () => {
    const a = await customerWithWallet();
    await committed((c) => deposit(c, a.wallet.id, '5000'));
    const toReverse = await committed((c) => deposit(c, a.wallet.id, '700'));
    await committed(async (c) => {
      const cash = await systemAccount(c, 'SYS_SETTLEMENT_INR');
      return postTransaction(c, {
        type: 'reversal',
        reversesId: toReverse,
        entries: [
          { accountId: a.wallet.id, direction: 'debit', amount: '700' },
          { accountId: cash, direction: 'credit', amount: '700' },
        ],
      });
    });

    const page1 = await request(app).get(`${API}/wallets/${a.wallet.id}/transactions?limit=2`).set(bearer(a.token));
    expect(page1.status).toBe(200);
    expect(page1.body.data.items).toHaveLength(2);
    expect(page1.body.data.items[0]).toMatchObject({ type: 'reversal', direction: 'debit', amount: '700' });
    expect(page1.body.data.items[1]).toMatchObject({ type: 'deposit', amount: '700', status: 'reversed' });
    expect(page1.body.data.nextCursor).toBeTruthy();

    const page2 = await request(app)
      .get(`${API}/wallets/${a.wallet.id}/transactions?limit=2&before=${page1.body.data.nextCursor}`)
      .set(bearer(a.token));
    expect(page2.body.data.items).toHaveLength(1);
    expect(page2.body.data.items[0]).toMatchObject({ type: 'deposit', amount: '5000', status: 'posted' });
    expect(page2.body.data.nextCursor).toBeNull();

    const wallet = await request(app).get(`${API}/wallets/${a.wallet.id}`).set(bearer(a.token));
    expect(wallet.body.data.balance.posted).toBe('5000');
  });

  it('filters by type and validates query values', async () => {
    const a = await customerWithWallet();
    await committed((c) => deposit(c, a.wallet.id, '100'));

    const deposits = await request(app)
      .get(`${API}/wallets/${a.wallet.id}/transactions?type=deposit`).set(bearer(a.token));
    expect(deposits.body.data.items).toHaveLength(1);

    const reversals = await request(app)
      .get(`${API}/wallets/${a.wallet.id}/transactions?type=reversal`).set(bearer(a.token));
    expect(reversals.body.data.items).toHaveLength(0);

    for (const q of ['limit=0', 'limit=500', 'type=magic', 'from=not-a-date']) {
      const bad = await request(app).get(`${API}/wallets/${a.wallet.id}/transactions?${q}`).set(bearer(a.token));
      expect(bad.status).toBe(400);
    }
  });
});

// ---------------------------------------------------------------
describe('beneficiaries', () => {
  it('adds a beneficiary by account number and rejects duplicates', async () => {
    const a = await customerWithWallet();
    const b = await customerWithWallet();
    const url = `${API}/customers/${a.user.customerId}/beneficiaries`;

    const add = await request(app).post(url).set(bearer(a.token))
      .send({ accountNumber: b.wallet.accountNumber, nickname: '  Rent  ' });
    expect(add.status).toBe(201);
    expect(add.body.data).toMatchObject({ nickname: 'Rent', accountNumber: b.wallet.accountNumber });

    const list = await request(app).get(url).set(bearer(a.token));
    expect(list.body.data).toHaveLength(1);

    const dup = await request(app).post(url).set(bearer(a.token))
      .send({ accountNumber: b.wallet.accountNumber, nickname: 'Again' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('BENEFICIARY_EXISTS');
  });

  it('rejects own wallet, unknown accounts and malformed account numbers', async () => {
    const a = await customerWithWallet();
    const url = `${API}/customers/${a.user.customerId}/beneficiaries`;

    const own = await request(app).post(url).set(bearer(a.token))
      .send({ accountNumber: a.wallet.accountNumber, nickname: 'Me' });
    expect(own.status).toBe(422);
    expect(own.body.error.code).toBe('OWN_ACCOUNT');

    const unknown = await request(app).post(url).set(bearer(a.token))
      .send({ accountNumber: 'FC0000000000', nickname: 'Ghost' });
    expect(unknown.status).toBe(422);
    expect(unknown.body.error.code).toBe('ACCOUNT_NOT_FOUND');

    const malformed = await request(app).post(url).set(bearer(a.token))
      .send({ accountNumber: 'XYZ', nickname: 'Bad' });
    expect(malformed.status).toBe(400);
  });

  it('removes a beneficiary, hides it, and allows adding it again', async () => {
    const a = await customerWithWallet();
    const b = await customerWithWallet();
    const url = `${API}/customers/${a.user.customerId}/beneficiaries`;

    const add = await request(app).post(url).set(bearer(a.token))
      .send({ accountNumber: b.wallet.accountNumber, nickname: 'Friend' });
    const id = add.body.data.id;

    expect((await request(app).delete(`${url}/${id}`).set(bearer(a.token))).status).toBe(204);
    expect((await request(app).get(url).set(bearer(a.token))).body.data).toHaveLength(0);
    expect((await request(app).delete(`${url}/${id}`).set(bearer(a.token))).status).toBe(404);

    const again = await request(app).post(url).set(bearer(a.token))
      .send({ accountNumber: b.wallet.accountNumber, nickname: 'Friend' });
    expect(again.status).toBe(201);
  });

  it('protects beneficiaries from other customers and blocks staff writes', async () => {
    const a = await customerWithWallet();
    const b = await customerWithWallet();
    const intruder = await customerWithWallet();
    const url = `${API}/customers/${a.user.customerId}/beneficiaries`;

    const add = await request(app).post(url).set(bearer(a.token))
      .send({ accountNumber: b.wallet.accountNumber, nickname: 'Friend' });

    expect((await request(app).get(url).set(bearer(intruder.token))).status).toBe(404);
    expect((await request(app).delete(`${url}/${add.body.data.id}`).set(bearer(intruder.token))).status).toBe(404);

    const staff = await login(await createStaff('support_agent'));
    const staffRead = await request(app).get(url).set(bearer(staff.accessToken));
    expect(staffRead.status).toBe(200);
    expect(staffRead.body.data).toHaveLength(1);

    const staffWrite = await request(app).post(url).set(bearer(staff.accessToken))
      .send({ accountNumber: b.wallet.accountNumber, nickname: 'Staff add' });
    expect(staffWrite.status).toBe(403);
  });
});