import { createHmac, randomUUID } from 'node:crypto';
import { UnrecoverableError } from 'bullmq';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config';
import { pool } from '../src/db';
import { setPaymentProvider, type PaymentProvider } from '../src/integrations/provider';
import { processWebhookEvent, verifySignature } from '../src/modules/payments/webhook';
import { setEnqueuer, type WebhookJob } from '../src/queue';
import { app, bearer, customerWithWallet } from './api-helpers';

const SECRET = 'test_webhook_secret_0123456789';
const sign = (raw: string) => createHmac('sha256', SECRET).update(raw).digest('hex');

const fakeProvider: PaymentProvider = {
  name: 'fake',
  async createPaymentLink(i) {
    return { id: `plink_${i.referenceId}`, shortUrl: 'https://rzp.io/i/test', status: 'created' };
  },
};

let jobs: WebhookJob[];
beforeAll(() => {
  config.razorpay.webhookSecret = SECRET;
  setPaymentProvider(fakeProvider);
});
beforeEach(() => {
  jobs = [];
  setEnqueuer(async (job) => {
    jobs.push(job);
  });
});
afterAll(() => {
  setEnqueuer(undefined);
  setPaymentProvider(undefined);
});

/** A customer with a wallet and one pending top-up of INR 500. */
async function pendingTopUp() {
  const { token, wallet } = await customerWithWallet();
  const res = await request(app)
    .post('/api/v1/payment-intents')
    .set(bearer(token))
    .set('Idempotency-Key', randomUUID())
    .send({ walletId: wallet.id, amount: '50000' });
  return { token, walletId: wallet.id, intentId: res.body.data.id as string };
}

function paidEvent(intentId: string, amount = 50000) {
  return {
    entity: 'event',
    event: 'payment_link.paid',
    payload: {
      payment_link: { entity: { id: `plink_${intentId}`, reference_id: intentId, status: 'paid' } },
      payment: { entity: { id: `pay_${randomUUID()}`, amount, currency: 'INR', status: 'captured' } },
    },
  };
}

async function deliver(body: unknown, opts: { eventId?: string; signature?: string } = {}) {
  const raw = JSON.stringify(body);
  const eventId = opts.eventId ?? `evt_${randomUUID()}`;
  const res = await request(app)
    .post('/api/v1/webhooks/razorpay')
    .set('Content-Type', 'application/json')
    .set('X-Razorpay-Event-Id', eventId)
    .set('X-Razorpay-Signature', opts.signature ?? sign(raw))
    .send(raw);
  return { eventId, res };
}

async function walletBalance(walletId: string) {
  const { rows } = await pool.query(`SELECT posted_balance FROM account_available_balances WHERE account_id = $1`, [walletId]);
  return (rows[0]?.posted_balance as string | undefined) ?? '0';
}

async function storedEvent(eventId: string) {
  const { rows } = await pool.query(`SELECT * FROM webhook_events WHERE event_id = $1`, [eventId]);
  return rows[0];
}

describe('POST /webhooks/razorpay', () => {
  it('rejects a wrong signature and stores nothing', async () => {
    const { intentId } = await pendingTopUp();
    const { eventId, res } = await deliver(paidEvent(intentId), { signature: 'a'.repeat(64) });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_SIGNATURE');
    expect(await storedEvent(eventId)).toBeUndefined();
    expect(jobs).toHaveLength(0);
  });

  it('rejects a missing signature', async () => {
    const { intentId } = await pendingTopUp();
    const { res } = await deliver(paidEvent(intentId), { signature: '' });
    expect(res.status).toBe(401);
  });

  it('stores a valid event and queues one job', async () => {
    const { intentId } = await pendingTopUp();
    const { eventId, res } = await deliver(paidEvent(intentId));

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ received: true, duplicate: false });
    expect(await storedEvent(eventId)).toMatchObject({ event_type: 'payment_link.paid', processed_at: null });
    expect(jobs).toEqual([{ provider: 'razorpay', eventId }]);
  });

  it('ignores a duplicate delivery of an already processed event', async () => {
    const { intentId } = await pendingTopUp();
    const body = paidEvent(intentId);
    const { eventId } = await deliver(body);
    await processWebhookEvent({ provider: 'razorpay', eventId });
    jobs = [];

    const { res } = await deliver(body, { eventId });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ received: true, duplicate: true });
    expect(jobs).toHaveLength(0);
  });

  it('re-queues a duplicate that was not processed yet (safe: job id = event id)', async () => {
    const { intentId } = await pendingTopUp();
    const body = paidEvent(intentId);
    const { eventId } = await deliver(body);
    const { res } = await deliver(body, { eventId });

    expect(res.body.data.duplicate).toBe(true);
    expect(jobs).toHaveLength(2);
  });
});

describe('worker: processWebhookEvent', () => {
  it('credits the wallet through the ledger and marks the intent succeeded', async () => {
    const { token, walletId, intentId } = await pendingTopUp();
    const { eventId } = await deliver(paidEvent(intentId));

    expect(await processWebhookEvent({ provider: 'razorpay', eventId })).toBe('credited');
    expect(await walletBalance(walletId)).toBe('50000');

    const intent = await request(app).get(`/api/v1/payment-intents/${intentId}`).set(bearer(token));
    expect(intent.body.data.status).toBe('succeeded');
    const tx = await pool.query(`SELECT type FROM ledger_transactions WHERE idempotency_key = $1`, [`payment:${intentId}`]);
    expect(tx.rows).toEqual([{ type: 'deposit' }]);
    expect((await storedEvent(eventId)).processed_at).not.toBeNull();
  });

  it('two workers on the same event at once credit only once', async () => {
    const { walletId, intentId } = await pendingTopUp();
    const { eventId } = await deliver(paidEvent(intentId));

    const results = await Promise.all([
      processWebhookEvent({ provider: 'razorpay', eventId }),
      processWebhookEvent({ provider: 'razorpay', eventId }),
    ]);
    expect(results.sort()).toEqual(['credited', 'duplicate']);
    expect(await walletBalance(walletId)).toBe('50000');
  });

  it('a second event for the same payment does not credit again', async () => {
    const { walletId, intentId } = await pendingTopUp();
    const first = await deliver(paidEvent(intentId));
    const second = await deliver(paidEvent(intentId));

    expect(await processWebhookEvent({ provider: 'razorpay', eventId: first.eventId })).toBe('credited');
    expect(await processWebhookEvent({ provider: 'razorpay', eventId: second.eventId })).toBe('already_credited');
    expect(await walletBalance(walletId)).toBe('50000');
  });

  it('refuses a paid amount that does not match (no retry, nothing credited)', async () => {
    const { token, walletId, intentId } = await pendingTopUp();
    const { eventId } = await deliver(paidEvent(intentId, 40000));

    await expect(processWebhookEvent({ provider: 'razorpay', eventId })).rejects.toBeInstanceOf(UnrecoverableError);
    expect(await walletBalance(walletId)).toBe('0');
    const intent = await request(app).get(`/api/v1/payment-intents/${intentId}`).set(bearer(token));
    expect(intent.body.data.status).toBe('pending');
    expect(await storedEvent(eventId)).toMatchObject({ processed_at: null, attempts: 1 });
    expect((await storedEvent(eventId)).last_error).toMatch(/does not match/);
  });

  it('marks the intent expired on payment_link.expired', async () => {
    const { token, intentId } = await pendingTopUp();
    const { eventId } = await deliver({
      event: 'payment_link.expired',
      payload: { payment_link: { entity: { id: `plink_${intentId}` } } },
    });

    expect(await processWebhookEvent({ provider: 'razorpay', eventId })).toBe('expired');
    const intent = await request(app).get(`/api/v1/payment-intents/${intentId}`).set(bearer(token));
    expect(intent.body.data.status).toBe('expired');
  });

  it('ignores event types we do not handle, but marks them processed', async () => {
    const { eventId } = await deliver({ event: 'order.paid', payload: {} });
    expect(await processWebhookEvent({ provider: 'razorpay', eventId })).toBe('ignored');
    expect((await storedEvent(eventId)).processed_at).not.toBeNull();
  });
});

describe('verifySignature', () => {
  it('fails when even one byte of the body changes', () => {
    const raw = '{"event":"payment_link.paid","amount":50000}';
    const signature = sign(raw);
    expect(verifySignature(Buffer.from(raw), signature, SECRET)).toBe(true);
    expect(verifySignature(Buffer.from(raw.replace('50000', '90000')), signature, SECRET)).toBe(false);
  });
});