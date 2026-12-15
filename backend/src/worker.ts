import { Worker } from 'bullmq';
import { pool } from './db';
import { log } from './logger';
import { sendNotification } from './modules/notifications/service';
import { processWebhookEvent } from './modules/payments/webhook';
import { closeQueue, isWebhookJob, PAYMENTS_QUEUE, redisConnection, type QueueJob } from './queue';

// Runs separately from the API: npm run worker -w backend
const worker = new Worker<QueueJob>(
  PAYMENTS_QUEUE,
  (job) => (isWebhookJob(job.data) ? processWebhookEvent(job.data) : sendNotification(job.data.notificationId)),
  { connection: redisConnection(true), concurrency: 5 },
);

worker.on('completed', (job, result) => log.info('job completed', { jobId: job.id, name: job.name, result }));
worker.on('failed', (job, err) =>
  log.error('job failed', { jobId: job?.id, name: job?.name, attemptsMade: job?.attemptsMade, error: err.message }),
);
log.info('worker started', { queue: PAYMENTS_QUEUE });

async function shutdown(signal: string) {
  log.info('worker shutting down', { signal });
  await worker.close(); // finishes the current job first
  await closeQueue();
  await pool.end();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));