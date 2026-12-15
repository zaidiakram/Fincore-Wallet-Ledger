import { Worker } from 'bullmq';
import { pool } from './db';
import { log } from './logger';
import { processWebhookEvent } from './modules/payments/webhook';
import { PAYMENTS_QUEUE, redisConnection, type WebhookJob } from './queue';

// Runs separately from the API: npm run worker -w backend
const worker = new Worker<WebhookJob>(PAYMENTS_QUEUE, (job) => processWebhookEvent(job.data), {
  connection: redisConnection(true),
  concurrency: 5,
});

worker.on('completed', (job, result) => log.info('job completed', { jobId: job.id, result }));
worker.on('failed', (job, err) =>
  log.error('job failed', { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message }),
);
log.info('worker started', { queue: PAYMENTS_QUEUE });

async function shutdown(signal: string) {
  log.info('worker shutting down', { signal });
  await worker.close(); // finishes the current job first
  await pool.end();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));