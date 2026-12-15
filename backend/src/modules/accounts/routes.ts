import { Router } from 'express';
import { ok } from '../../http';
import { currentUser, requireAuth } from '../auth/middleware';
import {
  addBeneficiarySchema, beneficiaryParams, createWalletSchema, customerParams, historyQuery, walletParams,
} from './schema';
import * as service from './service';

// requireAuth is added per route (not router.use) so unknown URLs still return 404.
export const accountsRouter = Router();

// ---------- customers ----------
accountsRouter.get('/customers/:customerId', requireAuth, async (req, res) => {
  const { customerId } = customerParams.parse(req.params);
  ok(res, await service.getCustomer(currentUser(res), customerId));
});

// ---------- wallets ----------
accountsRouter.get('/customers/:customerId/wallets', requireAuth, async (req, res) => {
  const { customerId } = customerParams.parse(req.params);
  ok(res, await service.listWallets(currentUser(res), customerId));
});

accountsRouter.post('/customers/:customerId/wallets', requireAuth, async (req, res) => {
  const { customerId } = customerParams.parse(req.params);
  const { currency } = createWalletSchema.parse(req.body ?? {});
  ok(res, await service.createWallet(currentUser(res), customerId, currency, res.locals.requestId), 201);
});

accountsRouter.get('/wallets/:walletId', requireAuth, async (req, res) => {
  const { walletId } = walletParams.parse(req.params);
  ok(res, await service.getWallet(currentUser(res), walletId));
});

accountsRouter.get('/wallets/:walletId/transactions', requireAuth, async (req, res) => {
  const { walletId } = walletParams.parse(req.params);
  const query = historyQuery.parse(req.query);
  ok(res, await service.walletHistory(currentUser(res), walletId, query));
});

// ---------- beneficiaries ----------
accountsRouter.get('/customers/:customerId/beneficiaries', requireAuth, async (req, res) => {
  const { customerId } = customerParams.parse(req.params);
  ok(res, await service.listBeneficiaries(currentUser(res), customerId));
});

accountsRouter.post('/customers/:customerId/beneficiaries', requireAuth, async (req, res) => {
  const { customerId } = customerParams.parse(req.params);
  const input = addBeneficiarySchema.parse(req.body);
  ok(res, await service.addBeneficiary(currentUser(res), customerId, input, res.locals.requestId), 201);
});

accountsRouter.delete('/customers/:customerId/beneficiaries/:beneficiaryId', requireAuth, async (req, res) => {
  const { customerId, beneficiaryId } = beneficiaryParams.parse(req.params);
  await service.removeBeneficiary(currentUser(res), customerId, beneficiaryId, res.locals.requestId);
  res.status(204).end();
});