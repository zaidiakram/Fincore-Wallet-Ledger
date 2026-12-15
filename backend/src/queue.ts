import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from './config';

export const PAYMENTS_QUEUE = 'payments';
export type WebhookJob = { provider: string; eventId: string };

/** forWorker: wait for Redis to come back. API side: fail fast so the caller gets an error. */
export function redisConnection(forWorker: boolean): Redis {
  if (!config.redisUrl) throw new Error('REDIS_URL is not set');
  return new Redis(config.redisUrl, { maxRetriesPerRequest: forWorker ? null : 1, connectTimeout: 5000 });
}

let queue: Queue<WebhookJob> | undefined;
let override: ((job: WebhookJob) => Promise<void>) | undefined;

export async function enqueueWebhook(job: WebhookJob): Promise<void> {
  if (override) return override(job);
  queue ??= new Queue<WebhookJob>(PAYMENTS_QUEUE, { connection: redisConnection(false) });
  await queue.add('webhook', job, {
    jobId: `${job.provider}-${job.eventId}`,
    attempts: 5,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: 1000,
    removeOnFail: false,
  });
}

/** Test hook: capture jobs instead of sending them to Redis (undefined to reset). */
export function setEnqueuer(fn: ((job: WebhookJob) => Promise<void>) | undefined): void {
  override = fn;
}