import { pool } from '../db';
import { closeQueue } from '../queue';
import { findStuck, requeueStuck } from '../recovery';

// npm run jobs:recover -w backend              -> list stuck work (changes nothing)
// npm run jobs:recover -w backend -- --retry   -> queue it again
async function main() {
  const retry = process.argv.includes('--retry');
  const report = await findStuck();

  console.log(`Unprocessed webhook events: ${report.webhookEvents.length}`);
  if (report.webhookEvents.length) console.table(report.webhookEvents);
  console.log(`Failed or stuck notifications: ${report.notifications.length}`);
  if (report.notifications.length) console.table(report.notifications);

  if (!retry) {
    console.log('Dry run: nothing changed. Add --retry to queue them again.');
    return;
  }
  await requeueStuck(report);
  console.log(`Queued again: ${report.webhookEvents.length} webhook event(s), ${report.notifications.length} notification(s).`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeQueue();
    await pool.end();
  });