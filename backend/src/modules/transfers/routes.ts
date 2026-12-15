import { Router } from 'express';
import { ok } from '../../http';
import { currentUser, requireAuth, requireRole, requireStepUp } from '../auth/middleware';
import { createTransferSchema, parseIdempotencyKey, reverseSchema, transferParams } from './schema';
import * as service from './service';

export const transfersRouter = Router();

// Send money: customer + recent re-authentication (transaction confirmation) + idempotency key.
transfersRouter.post('/transfers', requireAuth, requireRole('customer'), requireStepUp, async (req, res) => {
  const key = parseIdempotencyKey(req.header('idempotency-key'));
  const input = createTransferSchema.parse(req.body);
  const result = await service.createTransfer(currentUser(res), input, key, res.locals.requestId);
  if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
  res.status(result.status).json({ ...result.body, requestId: res.locals.requestId });
});

transfersRouter.get('/transfers/:transferId', requireAuth, async (req, res) => {
  const { transferId } = transferParams.parse(req.params);
  ok(res, await service.getTransfer(currentUser(res), transferId));
});

// Reversal: finance admin only, with re-authentication.
transfersRouter.post(
  '/transfers/:transferId/reverse',
  requireAuth,
  requireRole('finance_admin'),
  requireStepUp,
  async (req, res) => {
    const { transferId } = transferParams.parse(req.params);
    const { reason } = reverseSchema.parse(req.body);
    ok(res, await service.reverseTransfer(currentUser(res), transferId, reason, res.locals.requestId));
  },
);