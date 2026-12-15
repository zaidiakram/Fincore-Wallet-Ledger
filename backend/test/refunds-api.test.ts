import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config';
import { pool, withTransaction } from '../src/db';
import { setPaymentProvider, type PaymentProvider, type RefundInput } from '../src/integrations/provider';
import { processWebhookEvent } from '../src/modules/payments/webhook';
import { setEnqueuer } from '../src/queue';
import { app, bearer, createStaff, customerWithWallet, login, PASSWORD } from './api-helpers';

const SECRET = 'test_webhook_secret_0123456789';
let refundCalls: RefundInput[];
let refundShouldFail: boolean;

const fakeProvider: PaymentProvider = {
  name: 'fake',
  async createPaymentLink(i) {
    return { id: `plink_${i.referenceId}`, shortUrl: 'https://rzp.io/i/test', status: 'created' };
  },
  async refundPayment(input) {
    if (refundShouldFail) throw new Error('provider down');
    refundCalls.push(input);
    return { id: `rfnd_${input.paymentIntentId}`, status: 'processed' };
  },
};

beforeAll(() => {
  config.razorpay.webhookSecret = SECRET;
  setPaymentProvider(fakeProvider);
  setEnqueuer(async () => {}); // jobs are not needed here
});
beforeEach(() => {
  refundCalls = [];
  refundShouldFail = false;
});
afterAll(() => {
  setPaymentProvider(undefined);
  setEnqueuer(undefined);
});

/** A customer whose INR 500 top-up was paid and credited to the wallet. */
async function succeededTopUp() {
  const { token, wallet } = await customerWithWallet();
  const created = await request(app)
    .post('/api/v1/payment-intents')
    .set(bearer(token))
    .set('Idempotency-Key', randomUUID())
    .send({ walletId: wallet.id, amount: '50000' });
  const intentId = created.body.data.id as string;

  const raw = JSON.stringify({
    event: 'payment_link.paid',
    payload: {
      payment_link: { entity: { id: `plink_${intentId}`, reference_id: intentId } },
      payment: { entity: { id: `pay_${randomUUID()}`, amount: 50000, currency: 'INR' } },
    },
  });
  const eventId = `evt_${randomUUID()}`;
  await request(app)
    .post('/api/v1/webhooks/razorpay')
    .set('Content-Type', 'application/json')
    .set('X-Razorpay-Event-Id', eventId)
    .set('X-Razorpay-Signature', createHmac('sha256', SECRET).update(raw).digest('hex'))
    .send(raw);
  expect(await processWebhookEvent({ provider: 'razorpay', eventId })).toBe('credited');
  return { token, walletId: wallet.id, intentId };
}

async function financeAdminToken() {
  return (await login(await createStaff('finance_admin'))).accessToken;
}

/** Refund request with a fresh step-up token (password re-entered). */
async function refund(token: string, intentId: string, reason = 'Customer asked for a refund') {
  const reauth = await request(app).post('/api/v1/auth/reauth').set(bearer(token)).send({ password: PASSWORD });
  return request(app)
    .post(`/api/v1/payment-intents/${intentId}/refund`)
    .set(bearer(token))
    .set('X-Step-Up-Token', reauth.body.data?.stepUpToken ?? '')
    .send({ reason });
}

async function walletBalance(walletId: string) {
  const { rows } = await pool.query(`SELECT posted_balance FROM account_available_balances WHERE account_id = $1`, [walletId]);
  return (rows[0]?.posted_balance as string | undefined) ?? '0';
}
describe('POST /payment-intents/:id/refund', () => {
  it('refunds a succeeded top-up through the ledger and records who did it', async () => {
    const t = await succeededTopUp();
    expect(await walletBalance(t.walletId)).toBe('50000');

    const res = await refund(await financeAdminToken(), t.intentId);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('refunded');
    expect(await walletBalance(t.walletId)).toBe('0');

    expect(refundCalls).toHaveLength(1);
    expect(refundCalls[0]).toMatchObject({ amountMinor: '50000', paymentIntentId: t.intentId });
    const tx = await pool.query(`SELECT type FROM ledger_transactions WHERE idempotency_key = $1`, [`refund:${t.intentId}`]);
    expect(tx.rows).toEqual([{ type: 'refund' }]);
    const audit = await pool.query(`SELECT 1 FROM audit_log WHERE action = 'payment_intent.refunded' AND entity_id = $1`, [t.intentId]);
    expect(audit.rowCount).toBe(1);
  });

  it('cannot refund the same payment twice', async () => {
    const t = await succeededTopUp();
    const admin = await financeAdminToken();
    expect((await refund(admin, t.intentId)).status).toBe(200);

    const again = await refund(admin, t.intentId);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVALID_STATE');
    expect(refundCalls).toHaveLength(1);
    expect(await walletBalance(t.walletId)).toBe('0');
  });

  it('refuses when the customer already spent the money (nothing changes)', async () => {
    const t = await succeededTopUp();
    // The customer spends INR 300 of the INR 500.
    await withTransaction(async (c) => {
      const fee = await c.query(`SELECT id FROM ledger_accounts WHERE code = 'SYS_FEE_REVENUE_INR'`);
      const tx = await c.query(`INSERT INTO ledger_transactions (type, idempotency_key) VALUES ('adjustment', $1) RETURNING id`, [
        `test:${randomUUID()}`,
      ]);
      await c.query(
        `INSERT INTO ledger_entries (transaction_id, account_id, currency, direction, amount)
         VALUES ($1, $2, 'INR', 'debit', 30000), ($1, $3, 'INR', 'credit', 30000)`,
        [tx.rows[0].id, t.walletId, fee.rows[0].id],
      );
    });

    const res = await refund(await financeAdminToken(), t.intentId);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('REFUND_INSUFFICIENT_FUNDS');
    expect(refundCalls).toHaveLength(0);
    expect(await walletBalance(t.walletId)).toBe('20000');
  });

  it('rolls back everything when the provider is down', async () => {
    const t = await succeededTopUp();
    refundShouldFail = true;

    const res = await refund(await financeAdminToken(), t.intentId);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('PROVIDER_UNAVAILABLE');
    expect(await walletBalance(t.walletId)).toBe('50000');
    const tx = await pool.query(`SELECT 1 FROM ledger_transactions WHERE idempotency_key = $1`, [`refund:${t.intentId}`]);
    expect(tx.rowCount).toBe(0);
    const intent = await pool.query(`SELECT status FROM payment_intents WHERE id = $1`, [t.intentId]);
    expect(intent.rows[0].status).toBe('succeeded');
  });

  it('only a finance admin with a fresh step-up can refund', async () => {
    const t = await succeededTopUp();
    expect((await refund(t.token, t.intentId)).status).toBe(403); // the customer

    const admin = await financeAdminToken();
    const noStepUp = await request(app)
      .post(`/api/v1/payment-intents/${t.intentId}/refund`)
      .set(bearer(admin))
      .send({ reason: 'Customer asked for a refund' });
    expect([401, 403]).toContain(noStepUp.status);
    expect(refundCalls).toHaveLength(0);
  });

  it('requires a reason', async () => {
    const t = await succeededTopUp();
    expect((await refund(await financeAdminToken(), t.intentId, 'x')).status).toBe(400);
    expect(refundCalls).toHaveLength(0);
  });

  it('the database refuses a "refunded" status without refund details', async () => {
    const t = await succeededTopUp();
    await expect(
      pool.query(`UPDATE payment_intents SET status = 'refunded' WHERE id = $1`, [t.intentId]),
    ).rejects.toMatchObject({ code: '23514' });
  });
});