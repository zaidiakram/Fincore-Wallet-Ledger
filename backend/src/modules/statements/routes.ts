import { Router } from 'express';
import { ok } from '../../http';
import { currentUser, requireAuth } from '../auth/middleware';
import { statementParams, statementQuery } from './schema';
import { walletStatement } from './service';

export const statementsRouter = Router();

statementsRouter.get('/wallets/:walletId/statement', requireAuth, async (req, res) => {
  const { walletId } = statementParams.parse(req.params);
  const query = statementQuery.parse(req.query);
  ok(res, await walletStatement(currentUser(res), walletId, query));
});