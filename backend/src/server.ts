import { createApp } from './app';
import { config } from './config';
import { pool } from './db';
import { log } from './logger';

const server = createApp().listen(config.port, () => {
  log.info('server started', { port: config.port, env: config.env });
});

// Graceful shutdown: finish open requests, then close the database pool.
function shutdown(signal: string) {
  log.info('shutting down', { signal });
  server.close(async () => {
    await pool.end();
    log.info('shutdown complete');
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));