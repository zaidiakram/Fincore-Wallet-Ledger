import { Router } from 'express';
import { ok } from '../../http';
import { currentUser, requireAuth, requireRole, requireStepUp } from '../auth/middleware';
import { parseIdempotencyKey } from '../transfers/schema';
import { refundSchema, refundTopUp } from './refund';
import { createTopUpSchema, paymentIntentParams } from './schema';
import * as service from './service';

export const paymentsRouter = Router();

paymentsRouter.post('/payment-intents', requireAuth, requireRole('customer'), async (req, res) => {
  const key = parseIdempotencyKey(req.header('idempotency-key'));
  const input = createTopUpSchema.parse(req.body);
  const result = await service.createTopUp(currentUser(res), input, key, res.locals.requestId);
  if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
  ok(res, result.data, result.replayed ? 200 : 201);
});

paymentsRouter.get('/payment-intents/:paymentIntentId', requireAuth, async (req, res) => {
  const { paymentIntentId } = paymentIntentParams.parse(req.params);
  ok(res, await service.getPaymentIntent(currentUser(res), paymentIntentId));
});

// Money going back out: finance admins only, with a fresh step-up (password re-entered).
paymentsRouter.post(
  '/payment-intents/:paymentIntentId/refund',
  requireAuth,
  requireRole('finance_admin'),
  requireStepUp,
  async (req, res) => {
    const { paymentIntentId } = paymentIntentParams.parse(req.params);
    const { reason } = refundSchema.parse(req.body);
    ok(res, await refundTopUp(currentUser(res), paymentIntentId, reason, res.locals.requestId));
  },
);