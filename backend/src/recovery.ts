import { pool } from './db';
import { enqueue } from './queue';

export type StuckReport = {
  webhookEvents: Array<{ event_id: string; event_type: string; attempts: number; last_error: string | null }>;
  notifications: Array<{ id: string; channel: string; status: string; attempts: number; last_error: string | null }>;
};

/** Work that should have finished by now: unprocessed webhooks, failed or long-pending notifications. */
export async function findStuck(olderThan = '5 minutes'): Promise<StuckReport> {
  const events = await pool.query<StuckReport['webhookEvents'][number]>(
    `SELECT event_id, event_type, attempts, last_error FROM webhook_events
     WHERE provider = 'razorpay' AND processed_at IS NULL AND received_at < now() - $1::interval
     ORDER BY received_at`,
    [olderThan],
  );
  const notifications = await pool.query<StuckReport['notifications'][number]>(
    `SELECT id, channel, status, attempts, last_error FROM notifications
     WHERE status = 'failed' OR (status = 'pending' AND created_at < now() - $1::interval)
     ORDER BY created_at`,
    [olderThan],
  );
  return { webhookEvents: events.rows, notifications: notifications.rows };
}

/** Queues everything in the report again. Safe: processing is idempotent. */
export async function requeueStuck(report: StuckReport): Promise<void> {
  for (const e of report.webhookEvents) {
    await enqueue({ provider: 'razorpay', eventId: e.event_id });
  }
  for (const n of report.notifications) {
    // A failed notification gets a fresh set of attempts.
    await pool.query(`UPDATE notifications SET status = 'pending', attempts = 0 WHERE id = $1 AND status = 'failed'`, [n.id]);
    await enqueue({ notificationId: n.id });
  }
}