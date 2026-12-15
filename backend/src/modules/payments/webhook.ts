import { createHmac, timingSafeEqual } from 'node:crypto';
import { UnrecoverableError } from 'bullmq';
import express, { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { writeAudit } from '../../audit';
import { config } from '../../config';
import { pool, withTransaction } from '../../db';
import { AppError, ok } from '../../http';
import { log } from '../../logger';
import { enqueue, enqueueWebhook, type WebhookJob } from '../../queue';
import { queueNotifications } from '../notifications/service';

/** HMAC-SHA256 of the exact raw body, compared in constant time. */
export function verifySignature(rawBody: Buffer, signature: string | undefined, secret: string): boolean {
  if (!signature) return false;
  const expected = Buffer.from(createHmac('sha256', secret).update(rawBody).digest('hex'));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export const webhookRouter = Router();

// Raw body (not JSON-parsed): the signature is computed over the exact bytes Razorpay sent.
webhookRouter.post('/webhooks/razorpay', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
  const secret = config.razorpay.webhookSecret;
  if (!secret) throw new AppError(503, 'PAYMENTS_DISABLED', 'Webhooks are not configured on this server');

  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!verifySignature(raw, req.header('x-razorpay-signature'), secret)) {
    throw new AppError(401, 'INVALID_SIGNATURE', 'Webhook signature is invalid');
  }
  const eventId = req.header('x-razorpay-event-id');
  if (!eventId || eventId.length > 255) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Missing x-razorpay-event-id header');
  }
  let body: { event?: unknown };
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new AppError(400, 'VALIDATION_ERROR', 'Webhook body is not valid JSON');
  }
  const eventType = typeof body.event === 'string' ? body.event : 'unknown';

  // The primary key (provider, event_id) makes a duplicate delivery a no-op.
  const inserted = await pool.query(
    `INSERT INTO webhook_events (provider, event_id, event_type, payload)
     VALUES ('razorpay', $1, $2, $3::jsonb) ON CONFLICT DO NOTHING`,
    [eventId, eventType, raw.toString('utf8')],
  );
  const duplicate = inserted.rowCount === 0;
  if (duplicate) {
    const { rows } = await pool.query(
      `SELECT processed_at FROM webhook_events WHERE provider = 'razorpay' AND event_id = $1`,
      [eventId],
    );
    if (rows[0]?.processed_at) {
      ok(res, { received: true, duplicate: true });
      return;
    }
  }
  // Not processed yet (new, or an earlier enqueue failed): queue it. Safe to repeat.
  await enqueueWebhook({ provider: 'razorpay', eventId });
  ok(res, { received: true, duplicate });
});
const paidPayload = z.object({
  payload: z.object({
    payment_link: z.object({ entity: z.object({ id: z.string(), reference_id: z.string() }) }),
    payment: z.object({ entity: z.object({ id: z.string(), amount: z.number().int(), currency: z.string() }) }),
  }),
});
const closedPayload = z.object({
  payload: z.object({ payment_link: z.object({ entity: z.object({ id: z.string() }) }) }),
});

export type WebhookOutcome = 'credited' | 'already_credited' | 'expired' | 'ignored' | 'duplicate';
type Handled = { outcome: WebhookOutcome; notificationIds: string[] };

/** Run by the worker. One DB transaction; safe to run any number of times for the same event. */
export async function processWebhookEvent(job: WebhookJob): Promise<WebhookOutcome> {
  let handled: Handled;
  try {
    handled = await withTransaction((c) => handleEvent(c, job));
  } catch (err) {
    await pool.query(
      `UPDATE webhook_events SET attempts = attempts + 1, last_error = $3 WHERE provider = $1 AND event_id = $2`,
      [job.provider, job.eventId, err instanceof Error ? err.message : String(err)],
    );
    throw err;
  }
  // Only after COMMIT. If queueing fails, the rows stay 'pending' and `npm run jobs:recover` sends them.
  for (const notificationId of handled.notificationIds) {
    try {
      await enqueue({ notificationId });
    } catch (err) {
      log.warn('could not queue notification', { notificationId, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return handled.outcome;
}

async function handleEvent(c: pg.PoolClient, job: WebhookJob): Promise<Handled> {
  // Row lock: two workers can never process the same event at the same time.
  const { rows } = await c.query<{ event_type: string; payload: unknown; processed_at: Date | null }>(
    `SELECT event_type, payload, processed_at FROM webhook_events
     WHERE provider = $1 AND event_id = $2 FOR UPDATE`,
    [job.provider, job.eventId],
  );
  const event = rows[0];
  if (!event) throw new UnrecoverableError('Webhook event not found');
  if (event.processed_at) return { outcome: 'duplicate', notificationIds: [] };

  let handled: Handled = { outcome: 'ignored', notificationIds: [] };
  if (event.event_type === 'payment_link.paid') {
    handled = await creditWallet(c, event.payload, job.eventId);
  } else if (event.event_type === 'payment_link.expired' || event.event_type === 'payment_link.cancelled') {
    handled = { outcome: await expireIntent(c, event.payload), notificationIds: [] };
  }

  await c.query(
    `UPDATE webhook_events SET processed_at = now(), attempts = attempts + 1, last_error = NULL
     WHERE provider = $1 AND event_id = $2`,
    [job.provider, job.eventId],
  );
  return handled;
}
async function creditWallet(c: pg.PoolClient, payload: unknown, eventId: string): Promise<Handled> {
  const parsed = paidPayload.safeParse(payload);
  if (!parsed.success) throw new UnrecoverableError('Malformed payment_link.paid payload');
  const link = parsed.data.payload.payment_link.entity;
  const payment = parsed.data.payload.payment.entity;

  const { rows } = await c.query<{
    id: string; customer_id: string; wallet_id: string; amount: string; currency: string; status: string;
  }>(
    `SELECT id, customer_id, wallet_id, amount, currency, status FROM payment_intents
     WHERE provider_reference = $1 FOR UPDATE`,
    [link.id],
  );
  const intent = rows[0];
  if (!intent || intent.id !== link.reference_id) throw new UnrecoverableError(`Unknown payment link ${link.id}`);
  if (intent.status === 'succeeded' || intent.status === 'refunded') {
    return { outcome: 'already_credited', notificationIds: [] };
  }
  if (intent.status !== 'pending') {
    throw new UnrecoverableError(`Payment received for a ${intent.status} intent: needs manual review`);
  }
  // Never trust the amount blindly: it must match what we asked for.
  if (String(payment.amount) !== intent.amount || payment.currency !== intent.currency) {
    throw new UnrecoverableError('Paid amount or currency does not match the payment intent');
  }

  const settlement = await c.query<{ id: string }>(`SELECT id FROM ledger_accounts WHERE code = $1`, [
    `SYS_SETTLEMENT_${intent.currency}`,
  ]);
  if (!settlement.rows[0]) throw new UnrecoverableError(`No settlement account for ${intent.currency}`);

  // Double entry: money arrives in our settlement (bank) account and is owed to the customer's wallet.
  const tx = await c.query<{ id: string }>(
    `INSERT INTO ledger_transactions (type, idempotency_key) VALUES ('deposit', $1) RETURNING id`,
    [`payment:${intent.id}`],
  );
  const txId = tx.rows[0].id;
  await c.query(
    `INSERT INTO ledger_entries (transaction_id, account_id, currency, direction, amount)
     VALUES ($1, $2, $3, 'debit', $4), ($1, $5, $3, 'credit', $4)`,
    [txId, settlement.rows[0].id, intent.currency, intent.amount, intent.wallet_id],
  );
  await c.query(
    `UPDATE payment_intents SET status = 'succeeded', provider_payment_id = $2, ledger_transaction_id = $3 WHERE id = $1`,
    [intent.id, payment.id, txId],
  );
  await writeAudit(c, {
    actorType: 'system', action: 'payment_intent.succeeded', entityType: 'payment_intent', entityId: intent.id,
    metadata: { amount: intent.amount, providerPaymentId: payment.id, eventId },
  });

  // Outbox: written in the same transaction as the money, sent after COMMIT.
  const notificationIds = await queueNotifications(c, intent.customer_id, 'wallet_topup_succeeded', {
    amount: intent.amount, currency: intent.currency, paymentIntentId: intent.id,
  });
  return { outcome: 'credited', notificationIds };
}
async function expireIntent(c: pg.PoolClient, payload: unknown): Promise<WebhookOutcome> {
  const parsed = closedPayload.safeParse(payload);
  if (!parsed.success) throw new UnrecoverableError('Malformed payment_link payload');
  const { rows } = await c.query<{ id: string }>(
    `UPDATE payment_intents SET status = 'expired' WHERE provider_reference = $1 AND status = 'pending' RETURNING id`,
    [parsed.data.payload.payment_link.entity.id],
  );
  if (rows[0]) {
    await writeAudit(c, { actorType: 'system', action: 'payment_intent.expired', entityType: 'payment_intent', entityId: rows[0].id });
  }
  return 'expired';
}