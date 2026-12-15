import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db';
import type { CreateLinkInput, PaymentLink, PaymentProvider } from '../src/integrations/provider';
import { setPaymentProvider } from '../src/integrations/provider';
import { ProviderError } from '../src/integrations/razorpay';
import { app, bearer, createStaff, customerWithWallet, login } from './api-helpers';

/** Stands in for Razorpay: no internet, counts calls, can pretend to be down. */
class FakeProvider implements PaymentProvider {
  readonly name = 'fake';
  calls: CreateLinkInput[] = [];
  fail = false;

  async createPaymentLink(input: CreateLinkInput): Promise<PaymentLink> {
    this.calls.push(input);
    if (this.fail) throw new ProviderError('Payment provider did not respond', true);
    return { id: `plink_${input.referenceId}`, shortUrl: `https://rzp.io/i/${input.referenceId.slice(0, 8)}`, status: 'created' };
  }
}

let fake: FakeProvider;
beforeEach(() => {
  fake = new FakeProvider();
  setPaymentProvider(fake);
});
afterAll(() => setPaymentProvider(undefined));

function topUp(token: string, body: unknown, key: string | null = randomUUID()) {
  const req = request(app).post('/api/v1/payment-intents').set(bearer(token));
  if (key) req.set('Idempotency-Key', key);
  return req.send(body as object);
}

describe('POST /payment-intents (wallet top-up)', () => {
  it('creates a pending intent with a checkout link', async () => {
    const { token, wallet } = await customerWithWallet();
    const res = await topUp(token, { walletId: wallet.id, amount: '50000' });

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      status: 'pending', walletId: wallet.id, amount: '50000', currency: 'INR', testMode: true,
    });
    expect(res.body.data.checkoutUrl).toMatch(/^https:\/\/rzp\.io\//);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toMatchObject({ referenceId: res.body.data.id, amountMinor: '50000', currency: 'INR' });
  });

  it('replays the same Idempotency-Key without calling the provider again', async () => {
    const { token, wallet } = await customerWithWallet();
    const key = randomUUID();
    const first = await topUp(token, { walletId: wallet.id, amount: '50000' }, key);
    const second = await topUp(token, { walletId: wallet.id, amount: '50000' }, key);

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.data.id).toBe(first.body.data.id);
    expect(fake.calls).toHaveLength(1);
  });

  it('rejects the same key with a different body', async () => {
    const { token, wallet } = await customerWithWallet();
    const key = randomUUID();
    await topUp(token, { walletId: wallet.id, amount: '50000' }, key);
    const res = await topUp(token, { walletId: wallet.id, amount: '60000' }, key);

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(fake.calls).toHaveLength(1);
  });

  it('returns 502 and marks the intent failed when the provider is down', async () => {
    const { token, wallet } = await customerWithWallet();
    fake.fail = true;
    const res = await topUp(token, { walletId: wallet.id, amount: '50000' });

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('PROVIDER_UNAVAILABLE');
    const id = res.body.error.details.paymentIntentId as string;

    const saved = await request(app).get(`/api/v1/payment-intents/${id}`).set(bearer(token));
    expect(saved.body.data).toMatchObject({ status: 'failed', failureReason: 'provider_unavailable' });
  });

  it('validates the amount (paise, as text, INR 1 to INR 1,00,000)', async () => {
    const { token, wallet } = await customerWithWallet();
    for (const amount of ['0', '99', '10000001', '12.5', 'abc', 50000]) {
      const res = await topUp(token, { walletId: wallet.id, amount });
      expect(res.status, `amount ${JSON.stringify(amount)}`).toBe(400);
    }
    expect(fake.calls).toHaveLength(0);
  });

  it('requires an Idempotency-Key', async () => {
    const { token, wallet } = await customerWithWallet();
    const res = await topUp(token, { walletId: wallet.id, amount: '50000' }, null);
    expect(res.status).toBe(400);
    expect(fake.calls).toHaveLength(0);
  });

  it("cannot top up another customer's wallet (404, no provider call)", async () => {
    const alice = await customerWithWallet();
    const bob = await customerWithWallet();
    const res = await topUp(bob.token, { walletId: alice.wallet.id, amount: '50000' });

    expect(res.status).toBe(404);
    expect(fake.calls).toHaveLength(0);
  });

  it('staff cannot create a top-up', async () => {
    const { wallet } = await customerWithWallet();
    const staff = await login(await createStaff('finance_admin'));
    const res = await topUp(staff.accessToken, { walletId: wallet.id, amount: '50000' });
    expect(res.status).toBe(403);
  });
});

describe('GET /payment-intents/:id', () => {
  it('owner and staff can read it, another customer gets 404', async () => {
    const owner = await customerWithWallet();
    const stranger = await customerWithWallet();
    const staff = await login(await createStaff('finance_admin'));
    const { body } = await topUp(owner.token, { walletId: owner.wallet.id, amount: '50000' });
    const url = `/api/v1/payment-intents/${body.data.id}`;

    expect((await request(app).get(url).set(bearer(owner.token))).status).toBe(200);
    expect((await request(app).get(url).set(bearer(staff.accessToken))).status).toBe(200);
    expect((await request(app).get(url).set(bearer(stranger.token))).status).toBe(404);
  });
});

describe('payment_intents database guards', () => {
  async function pendingIntent() {
    const { token, wallet } = await customerWithWallet();
    const res = await topUp(token, { walletId: wallet.id, amount: '50000' });
    return res.body.data.id as string;
  }

  it('blocks an illegal status change (pending -> refunded)', async () => {
    const id = await pendingIntent();
    await expect(
      pool.query(`UPDATE payment_intents SET status = 'refunded' WHERE id = $1`, [id]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('cannot be marked succeeded without a ledger transaction', async () => {
    const id = await pendingIntent();
    await expect(
      pool.query(`UPDATE payment_intents SET status = 'succeeded' WHERE id = $1`, [id]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('amount is immutable and rows cannot be deleted', async () => {
    const id = await pendingIntent();
    await expect(
      pool.query(`UPDATE payment_intents SET amount = 1 WHERE id = $1`, [id]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(pool.query(`DELETE FROM payment_intents WHERE id = $1`, [id])).rejects.toMatchObject({
      code: '42501',
    });
  });
});