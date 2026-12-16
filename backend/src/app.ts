import express from 'express';
import { apiDocsRouter } from './api-docs';
import { pool } from './db';
import { AppError, errorHandler, notFound, ok, requestContext } from './http';
import { accountsRouter } from './modules/accounts/routes';
import { auditRouter } from './modules/audit/routes';
import { authRouter } from './modules/auth/routes';
import { disputesRouter } from './modules/disputes/routes';
import { paymentsRouter } from './modules/payments/routes';
import { statementsRouter } from './modules/statements/routes';
import { webhookRouter } from './modules/payments/webhook';
import { transfersRouter } from './modules/transfers/routes';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(requestContext);

  
  app.use('/api/v1', webhookRouter);

  app.use(express.json({ limit: '100kb' }));

  // Liveness: is the process running?
  app.get('/health', (_req, res) => ok(res, { status: 'ok' }));

  // Readiness: can we reach the database?
  app.get('/ready', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      ok(res, { status: 'ready' });
    } catch {
      throw new AppError(503, 'NOT_READY', 'Database unavailable');
    }
  });

  // API contract: Swagger UI and the OpenAPI document
  app.use(apiDocsRouter());

  // Versioned API
  const v1 = express.Router();
  v1.use('/auth', authRouter);
  v1.use('/audit-events', auditRouter);
  v1.use(accountsRouter);
  v1.use(transfersRouter);
  v1.use(paymentsRouter);
  v1.use(disputesRouter);
  v1.use(statementsRouter);
  app.use('/api/v1', v1);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}