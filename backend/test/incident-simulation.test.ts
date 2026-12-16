import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config';
import { pool, withTransaction } from '../src/db';
import { setPaymentProvider, type PaymentProvider } from '../src/integrations/provider';
import { checkLedger } from '../src/ledger-check';
import { processWebhookEvent } from '../src/modules/payments/webhook';
import { setEnqueuer } from '../src/queue';
import { findStuck } from '../src/recovery';
import { app, bearer, customerWithWallet } from './api-helpers';

// A15 incident simulation: each scenario reproduces an incident and proves recovery.
const SECRET = 'test_webhook_secret_0123456789';
const fakeProvider: PaymentProvider = {
  name: 'fake',
  async createPaymentLink(i) {
    return { id: `plink_${i.referenceId}`, shortUrl: 'https://rzp.io/i/test', status: 'created' };
  },
};

beforeAll(() => {
  config.razorpay.webhookSecret = SECRET;
  setPaymentProvider(fakeProvider);
});
beforeEach(() => setEnqueuer(async () => {}));
afterAll(() => {
  setEnqueuer(undefined);
  setPaymentProvider(undefined);
});

async function pendingTopUp() {
  const { token, wallet } = await customerWithWallet();
  const res = await request(app)
    .post('/api/v1/payment-intents')
    .set(bearer(token))
    .set('Idempotency-Key', randomUUID())
    .send({ walletId: wallet.id, amount: '50000' });
  return { walletId: wallet.id, intentId: res.body.data.id as string };
}

function paidEvent(intentId: string, amount = 50000) {
  return JSON.stringify({
    event: 'payment_link.paid',
    payload: {
      payment_link: { entity: { id: `plink_${intentId}`, reference_id: intentId } },
      payment: { entity: { id: `pay_${randomUUID()}`, amount, currency: 'INR' } },
    },
  });
}

function deliver(raw: string, eventId: string) {
  return request(app)
    .post('/api/v1/webhooks/razorpay')
    .set('Content-Type', 'application/json')
    .set('X-Razorpay-Event-Id', eventId)
    .set('X-Razorpay-Signature', createHmac('sha256', SECRET).update(raw).digest('hex'))
    .send(raw);
}

async function balance(walletId: string) {
  const { rows } = await pool.query(`SELECT posted_balance FROM account_available_balances WHERE account_id = $1`, [walletId]);
  return (rows[0]?.posted_balance as string | undefined) ?? '0';
}
describe('INC-1 duplicate payment events', () => {
  it('a webhook storm (same event 5 times, 3 workers at once) credits the wallet exactly once', async () => {
    const t = await pendingTopUp();
    const raw = paidEvent(t.intentId);
    const eventId = `evt_${randomUUID()}`;

    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await deliver(raw, eventId)).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200]);

    const results = await Promise.all([1, 2, 3].map(() => processWebhookEvent({ provider: 'razorpay', eventId })));
    expect(results.filter((r) => r === 'credited')).toHaveLength(1);
    expect(await balance(t.walletId)).toBe('50000');

    const stored = await pool.query(`SELECT count(*)::int AS n FROM webhook_events WHERE event_id = $1`, [eventId]);
    expect(stored.rows[0].n).toBe(1);
  });

  it('the provider resends the same payment under a new event id: still credited once', async () => {
    const t = await pendingTopUp();
    const first = `evt_${randomUUID()}`;
    const second = `evt_${randomUUID()}`;
    await deliver(paidEvent(t.intentId), first);
    await deliver(paidEvent(t.intentId), second);

    expect(await processWebhookEvent({ provider: 'razorpay', eventId: first })).toBe('credited');
    expect(await processWebhookEvent({ provider: 'razorpay', eventId: second })).toBe('already_credited');
    expect(await balance(t.walletId)).toBe('50000');
  });
});

describe('INC-2 provider amount does not match our payment intent', () => {
  it('is not credited, keeps the reason, and shows up in the recovery report', async () => {
    const t = await pendingTopUp();
    const eventId = `evt_${randomUUID()}`;
    await deliver(paidEvent(t.intentId, 40000), eventId);

    await expect(processWebhookEvent({ provider: 'razorpay', eventId })).rejects.toThrow(/does not match/);
    expect(await balance(t.walletId)).toBe('0');
    const intent = await pool.query(`SELECT status FROM payment_intents WHERE id = $1`, [t.intentId]);
    expect(intent.rows[0].status).toBe('pending');

    const stuck = (await findStuck('0 seconds')).webhookEvents.find((e) => e.event_id === eventId);
    expect(stuck?.last_error).toMatch(/does not match/);
  });
});

describe('INC-3 unbalanced ledger attempt', () => {
  it('is refused at COMMIT and the whole ledger stays balanced', async () => {
    const t = await pendingTopUp();
    const attempt = withTransaction(async (c) => {
      const cash = await c.query(`SELECT id FROM ledger_accounts WHERE code = 'SYS_SETTLEMENT_INR'`);
      const tx = await c.query(`INSERT INTO ledger_transactions (type, idempotency_key) VALUES ('deposit', $1) RETURNING id`, [
        `incident:${randomUUID()}`,
      ]);
      await c.query(
        `INSERT INTO ledger_entries (transaction_id, account_id, currency, direction, amount)
         VALUES ($1, $2, 'INR', 'debit', 50000), ($1, $3, 'INR', 'credit', 5000)`,
        [tx.rows[0].id, cash.rows[0].id, t.walletId],
      );
    });
    await expect(attempt).rejects.toThrow();
    expect(await balance(t.walletId)).toBe('0');
  });
});

describe('Proof of recovery', () => {
  it('after every incident the ledger is balanced in every currency and every transaction', async () => {
    const result = await checkLedger(pool);
    expect(result.unbalancedTransactions).toEqual([]);
    expect(result.balanced).toBe(true);
  });
});