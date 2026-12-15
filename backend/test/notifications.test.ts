import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config';
import { pool } from '../src/db';
import { setPaymentProvider, type PaymentProvider } from '../src/integrations/provider';
import { sendNotification, setSenders } from '../src/modules/notifications/service';
import { processWebhookEvent } from '../src/modules/payments/webhook';
import { setEnqueuer, type QueueJob } from '../src/queue';
import { findStuck, requeueStuck } from '../src/recovery';
import { app, bearer, customerWithWallet } from './api-helpers';

const SECRET = 'test_webhook_secret_0123456789';
const fakeProvider: PaymentProvider = {
  name: 'fake',
  async createPaymentLink(i) {
    return { id: `plink_${i.referenceId}`, shortUrl: 'https://rzp.io/i/test', status: 'created' };
  },
};

let jobs: QueueJob[];
let emails: Array<{ to: string; subject: string; text: string }>;
let emailShouldFail: boolean;

beforeAll(() => {
  config.razorpay.webhookSecret = SECRET;
  setPaymentProvider(fakeProvider);
});
beforeEach(() => {
  jobs = [];
  emails = [];
  emailShouldFail = false;
  setEnqueuer(async (job) => {
    jobs.push(job);
  });
  // Fake email sender: nothing leaves the machine. SMS keeps the real (simulated) sender.
  setSenders({
    email: async (to, subject, text) => {
      if (emailShouldFail) throw new Error('SMTP down');
      emails.push({ to, subject, text });
      return { provider: 'ethereal', messageId: `msg_${randomUUID()}`, previewUrl: 'https://ethereal.email/message/test' };
    },
  });
});
afterAll(() => {
  setEnqueuer(undefined);
  setPaymentProvider(undefined);
  setSenders();
});
/** A customer with an INR 500 top-up whose "paid" webhook has been received (not processed yet). */
async function paidTopUp(opts: { phone?: string; amount?: number } = {}) {
  const { token, wallet, user } = await customerWithWallet();
  if (opts.phone) await pool.query(`UPDATE customers SET phone = $2 WHERE id = $1`, [user.customerId, opts.phone]);
  const intent = await request(app)
    .post('/api/v1/payment-intents')
    .set(bearer(token))
    .set('Idempotency-Key', randomUUID())
    .send({ walletId: wallet.id, amount: '50000' });
  const intentId = intent.body.data.id as string;

  const raw = JSON.stringify({
    event: 'payment_link.paid',
    payload: {
      payment_link: { entity: { id: `plink_${intentId}`, reference_id: intentId } },
      payment: { entity: { id: `pay_${randomUUID()}`, amount: opts.amount ?? 50000, currency: 'INR' } },
    },
  });
  const eventId = `evt_${randomUUID()}`;
  await request(app)
    .post('/api/v1/webhooks/razorpay')
    .set('Content-Type', 'application/json')
    .set('X-Razorpay-Event-Id', eventId)
    .set('X-Razorpay-Signature', createHmac('sha256', SECRET).update(raw).digest('hex'))
    .send(raw);
  return { customerId: user.customerId, eventId };
}

async function notificationsOf(customerId: string) {
  const { rows } = await pool.query(`SELECT * FROM notifications WHERE customer_id = $1 ORDER BY channel`, [customerId]);
  return rows;
}
const queuedNotificationIds = () => jobs.flatMap((j) => ('notificationId' in j ? [j.notificationId] : []));

describe('outbox: notifications are written together with the credit', () => {
  it('creates email + SMS rows in the credit transaction and queues them after commit', async () => {
    const t = await paidTopUp({ phone: '+919876543210' });
    expect(await processWebhookEvent({ provider: 'razorpay', eventId: t.eventId })).toBe('credited');

    const rows = await notificationsOf(t.customerId);
    expect(rows.map((r) => [r.channel, r.status])).toEqual([['email', 'pending'], ['sms', 'pending']]);
    expect(rows[1].recipient).toBe('+919876543210');
    expect(queuedNotificationIds().sort()).toEqual(rows.map((r) => r.id).sort());
  });

  it('a customer without a phone gets only an email', async () => {
    const t = await paidTopUp();
    await processWebhookEvent({ provider: 'razorpay', eventId: t.eventId });
    expect((await notificationsOf(t.customerId)).map((r) => r.channel)).toEqual(['email']);
  });

  it('writes nothing when the credit is refused (rolled back together)', async () => {
    const t = await paidTopUp({ amount: 40000 });
    await expect(processWebhookEvent({ provider: 'razorpay', eventId: t.eventId })).rejects.toThrow(/does not match/);
    expect(await notificationsOf(t.customerId)).toEqual([]);
    expect(queuedNotificationIds()).toEqual([]);
  });
});
/** A credited top-up with one pending email notification. */
async function pendingEmail() {
  const t = await paidTopUp();
  await processWebhookEvent({ provider: 'razorpay', eventId: t.eventId });
  const [row] = await notificationsOf(t.customerId);
  return { ...t, id: row.id as string, recipient: row.recipient as string };
}
async function notification(id: string) {
  const { rows } = await pool.query(`SELECT * FROM notifications WHERE id = $1`, [id]);
  return rows[0];
}

describe('sending notifications (worker)', () => {
  it('sends the email with the amount and a test-mode label', async () => {
    const n = await pendingEmail();
    expect(await sendNotification(n.id)).toBe('sent');

    expect(emails).toHaveLength(1);
    expect(emails[0].to).toBe(n.recipient);
    expect(emails[0].subject).toBe('INR 500.00 added to your FinCore wallet (test mode)');
    expect(emails[0].text).toContain('No real money was moved');
    expect(await notification(n.id)).toMatchObject({
      status: 'sent', provider: 'ethereal', preview_url: 'https://ethereal.email/message/test', attempts: 1, last_error: null,
    });
  });

  it('SMS is simulated and recorded as such', async () => {
    const t = await paidTopUp({ phone: '+919876543210' });
    await processWebhookEvent({ provider: 'razorpay', eventId: t.eventId });
    const sms = (await notificationsOf(t.customerId)).find((r) => r.channel === 'sms')!;

    expect(await sendNotification(sms.id)).toBe('sent');
    const row = await notification(sms.id);
    expect(row.provider).toBe('simulated');
    expect(row.provider_message_id).toMatch(/^sim_/);
  });

  it('never sends the same notification twice', async () => {
    const n = await pendingEmail();
    expect(await sendNotification(n.id)).toBe('sent');
    expect(await sendNotification(n.id)).toBe('skipped');
    expect(emails).toHaveLength(1);
  });

  it('records each failure and marks it failed after the last attempt', async () => {
    const n = await pendingEmail();
    emailShouldFail = true;

    await expect(sendNotification(n.id)).rejects.toThrow('SMTP down');
    expect(await notification(n.id)).toMatchObject({ status: 'pending', attempts: 1, last_error: 'SMTP down' });

    for (let i = 2; i <= 5; i++) await expect(sendNotification(n.id)).rejects.toThrow('SMTP down');
    expect(await notification(n.id)).toMatchObject({ status: 'failed', attempts: 5 });
  });
});
describe('recovery (npm run jobs:recover)', () => {
  it('finds a failed notification, and --retry sends it again', async () => {
    const n = await pendingEmail();
    emailShouldFail = true;
    for (let i = 1; i <= 5; i++) await expect(sendNotification(n.id)).rejects.toThrow();
    emailShouldFail = false;
    jobs = [];

    const mine = (await findStuck('0 seconds')).notifications.filter((r) => r.id === n.id);
    expect(mine).toMatchObject([{ status: 'failed', attempts: 5 }]);

    await requeueStuck({ webhookEvents: [], notifications: mine });
    expect(await notification(n.id)).toMatchObject({ status: 'pending', attempts: 0 });
    expect(jobs).toEqual([{ notificationId: n.id }]);
    expect(await sendNotification(n.id)).toBe('sent');
  });

  it('finds an unprocessed webhook event and queues it again', async () => {
    const t = await paidTopUp();
    jobs = [];

    const mine = (await findStuck('0 seconds')).webhookEvents.filter((e) => e.event_id === t.eventId);
    expect(mine).toHaveLength(1);

    await requeueStuck({ webhookEvents: mine, notifications: [] });
    expect(jobs).toEqual([{ provider: 'razorpay', eventId: t.eventId }]);
  });
});