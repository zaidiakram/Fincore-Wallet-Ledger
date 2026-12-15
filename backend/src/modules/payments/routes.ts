import { Router } from 'express';
import { ok } from '../../http';
import { currentUser, requireAuth, requireRole } from '../auth/middleware';
import { parseIdempotencyKey } from '../transfers/schema';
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