import { Router } from 'express';
import { ok } from '../../http';
import { currentUser, requireAuth, requireRole } from '../auth/middleware';
import { disputeParams, listDisputesQuery, openDisputeSchema, resolveDisputeSchema } from './schema';
import * as service from './service';

export const disputesRouter = Router();

disputesRouter.post('/disputes', requireAuth, requireRole('customer'), async (req, res) => {
  const input = openDisputeSchema.parse(req.body);
  ok(res, await service.openDispute(currentUser(res), input, res.locals.requestId), 201);
});

disputesRouter.get('/disputes', requireAuth, async (req, res) => {
  ok(res, await service.listDisputes(currentUser(res), listDisputesQuery.parse(req.query)));
});

disputesRouter.get('/disputes/:disputeId', requireAuth, async (req, res) => {
  const { disputeId } = disputeParams.parse(req.params);
  ok(res, await service.getDispute(currentUser(res), disputeId));
});

// Closing a dispute moves no money, so no step-up. Money goes back only via refund or reversal.
disputesRouter.post(
  '/disputes/:disputeId/resolve',
  requireAuth,
  requireRole('support_agent', 'finance_admin'),
  async (req, res) => {
    const { disputeId } = disputeParams.parse(req.params);
    const input = resolveDisputeSchema.parse(req.body);
    ok(res, await service.resolveDispute(currentUser(res), disputeId, input, res.locals.requestId));
  },
);