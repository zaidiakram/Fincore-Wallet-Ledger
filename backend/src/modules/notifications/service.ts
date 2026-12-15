import { randomUUID } from 'node:crypto';
import { UnrecoverableError } from 'bullmq';
import nodemailer, { type Transporter } from 'nodemailer';
import type pg from 'pg';
import { config } from '../../config';
import { pool } from '../../db';
import { log } from '../../logger';

export const MAX_SEND_ATTEMPTS = 5; // same as the job's attempts

type SendResult = { provider: string; messageId: string; previewUrl: string | null };
type Senders = {
  email(to: string, subject: string, text: string): Promise<SendResult>;
  sms(to: string, text: string): Promise<SendResult>;
};

let transporter: Transporter | undefined;

async function sendEmail(to: string, subject: string, text: string): Promise<SendResult> {
  const { host, port, user, pass, from } = config.smtp;
  if (!host || !user || !pass) throw new Error('Email is not configured (SMTP_HOST, SMTP_USER, SMTP_PASS)');
  transporter ??= nodemailer.createTransport({ host, port, auth: { user, pass }, connectionTimeout: 10_000 });
  const info = await transporter.sendMail({ from, to, subject, text });
  return { provider: 'ethereal', messageId: info.messageId, previewUrl: nodemailer.getTestMessageUrl(info) || null };
}

/** SIMULATED: no SMS provider is used. The message is only logged and recorded. */
async function sendSimulatedSms(to: string, text: string): Promise<SendResult> {
  const messageId = `sim_${randomUUID()}`;
  log.info('[SIMULATED SMS] not sent to a real phone', { to: mask(to), messageId, text });
  return { provider: 'simulated', messageId, previewUrl: null };
}

const defaultSenders: Senders = { email: sendEmail, sms: sendSimulatedSms };
let senders: Senders = defaultSenders;

/** Test hook: replace senders (no argument = back to real ones). */
export function setSenders(s?: Partial<Senders>): void {
  senders = { ...defaultSenders, ...s };
}

const mask = (v: string) => (v.length <= 4 ? '****' : `${'*'.repeat(v.length - 4)}${v.slice(-4)}`);

function money(amount: string, currency: string): string {
  const minor = BigInt(amount);
  return `${currency} ${minor / 100n}.${(minor % 100n).toString().padStart(2, '0')}`;
}

type Payload = Record<string, unknown>;

function render(template: string, p: Payload) {
  if (template === 'wallet_topup_succeeded') {
    const m = money(String(p.amount), String(p.currency));
    return {
      subject: `${m} added to your FinCore wallet (test mode)`,
      text:
        `Hi,\n\n${m} has been added to your FinCore wallet.\nReference: ${String(p.paymentIntentId)}\n\n` +
        'This is a simulated test-mode transaction. No real money was moved.',
      sms: `FinCore (TEST): ${m} added to your wallet. Ref ${String(p.paymentIntentId).slice(0, 8)}`,
    };
  }
  throw new UnrecoverableError(`Unknown notification template: ${template}`);
}

/**
 * Called INSIDE the money transaction (outbox). Email always; SMS only if the customer has a phone.
 * Returns the new notification ids, to be queued after COMMIT.
 */
export async function queueNotifications(
  c: pg.PoolClient,
  customerId: string,
  template: string,
  payload: Payload,
): Promise<string[]> {
  const { rows } = await c.query<{ email: string; phone: string | null }>(
    `SELECT email, phone FROM customers WHERE id = $1`,
    [customerId],
  );
  const customer = rows[0];
  if (!customer) return [];
  const targets: Array<['email' | 'sms', string]> = [['email', customer.email]];
  if (customer.phone) targets.push(['sms', customer.phone]);

  const ids: string[] = [];
  for (const [channel, recipient] of targets) {
    const r = await c.query<{ id: string }>(
      `INSERT INTO notifications (customer_id, channel, template, recipient, payload)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [customerId, channel, template, recipient, JSON.stringify(payload)],
    );
    ids.push(r.rows[0].id);
  }
  return ids;
}

/** Run by the worker. Sends one pending notification; safe to call again (sent ones are skipped). */
export async function sendNotification(id: string): Promise<'sent' | 'skipped'> {
  const { rows } = await pool.query<{
    channel: 'email' | 'sms'; template: string; recipient: string; payload: Payload; status: string;
  }>(`SELECT channel, template, recipient, payload, status FROM notifications WHERE id = $1`, [id]);
  const n = rows[0];
  if (!n) throw new UnrecoverableError('Notification not found');
  if (n.status !== 'pending') return 'skipped';

  try {
    const msg = render(n.template, n.payload);
    const result =
      n.channel === 'email' ? await senders.email(n.recipient, msg.subject, msg.text) : await senders.sms(n.recipient, msg.sms);
    await pool.query(
      `UPDATE notifications
       SET status = 'sent', sent_at = now(), attempts = attempts + 1, last_error = NULL,
           provider = $2, provider_message_id = $3, preview_url = $4
       WHERE id = $1 AND status = 'pending'`,
      [id, result.provider, result.messageId, result.previewUrl],
    );
    log.info('notification sent', { notificationId: id, channel: n.channel, provider: result.provider, previewUrl: result.previewUrl });
    return 'sent';
  } catch (err) {
    // After the last attempt the row is marked 'failed' so it shows up for recovery.
    await pool.query(
      `UPDATE notifications
       SET attempts = attempts + 1, last_error = $2,
           status = CASE WHEN attempts + 1 >= $3 THEN 'failed' ELSE status END
       WHERE id = $1`,
      [id, err instanceof Error ? err.message : String(err), MAX_SEND_ATTEMPTS],
    );
    throw err;
  }
}