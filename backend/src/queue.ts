import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from './config';

export const PAYMENTS_QUEUE = 'payments';
export type WebhookJob = { provider: string; eventId: string };
export type NotificationJob = { notificationId: string };
export type QueueJob = WebhookJob | NotificationJob;

export const isWebhookJob = (job: QueueJob): job is WebhookJob => 'eventId' in job;
const jobIdFor = (job: QueueJob) =>
  isWebhookJob(job) ? `${job.provider}-${job.eventId}` : `notification-${job.notificationId}`;

/** forWorker: wait for Redis to come back. API side: fail fast so the caller gets an error. */
export function redisConnection(forWorker: boolean): Redis {
  if (!config.redisUrl) throw new Error('REDIS_URL is not set');
  return new Redis(config.redisUrl, { maxRetriesPerRequest: forWorker ? null : 1, connectTimeout: 5000 });
}

let queue: Queue<QueueJob> | undefined;
let override: ((job: QueueJob) => Promise<void>) | undefined;

export async function enqueue(job: QueueJob): Promise<void> {
  if (override) return override(job);
  queue ??= new Queue<QueueJob>(PAYMENTS_QUEUE, { connection: redisConnection(false) });
  const jobId = jobIdFor(job); // same id = never queued twice

  // BullMQ keeps failed jobs (removeOnFail: false), and adding the same id again is ignored.
  // So a failed job is retried instead (used by the recovery command).
  const existing = await queue.getJob(jobId);
  if (existing && (await existing.isFailed())) {
    await existing.retry();
    return;
  }
  await queue.add(isWebhookJob(job) ? 'webhook' : 'notification', job, {
    jobId,
    attempts: 5,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: 1000,
    removeOnFail: false,
  });
}

export const enqueueWebhook = (job: WebhookJob) => enqueue(job);

export async function closeQueue(): Promise<void> {
  await queue?.close();
  queue = undefined;
}

/** Test hook: capture jobs instead of sending them to Redis (undefined to reset). */
export function setEnqueuer(fn: ((job: QueueJob) => Promise<void>) | undefined): void {
  override = fn;
}