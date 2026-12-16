import { Router } from 'express';
import { ok } from '../../http';
import { currentUser, requireAuth } from '../auth/middleware';
import { statementToCsv } from './csv';
import { statementParams, statementQuery } from './schema';
import { walletStatement } from './service';

export const statementsRouter = Router();

statementsRouter.get('/wallets/:walletId/statement', requireAuth, async (req, res) => {
  const { walletId } = statementParams.parse(req.params);
  const query = statementQuery.parse(req.query);
  const statement = await walletStatement(currentUser(res), walletId, query);

  if (query.format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="statement-${query.from}-to-${query.to}.csv"`);
    res.send(statementToCsv(statement));
    return;
  }
  ok(res, statement);
});