import { Router } from 'express';
import { ok } from '../../http';
import { currentUser, requireAuth } from './middleware';
import { loginSchema, mfaVerifySchema, reauthSchema, refreshSchema, registerSchema } from './schema';
import * as service from './service';

export const authRouter = Router();

authRouter.post('/register', async (req, res) => {
  const input = registerSchema.parse(req.body);
  ok(res, await service.register(input, res.locals.requestId), 201);
});

authRouter.post('/login', async (req, res) => {
  const input = loginSchema.parse(req.body);
  ok(res, await service.login(input, res.locals.requestId));
});

authRouter.post('/mfa/verify', async (req, res) => {
  const input = mfaVerifySchema.parse(req.body);
  ok(res, await service.verifyMfa(input, res.locals.requestId));
});

authRouter.post('/refresh', async (req, res) => {
  const input = refreshSchema.parse(req.body);
  ok(res, await service.refresh(input, res.locals.requestId));
});

authRouter.post('/logout', async (req, res) => {
  const input = refreshSchema.parse(req.body);
  await service.logout(input, res.locals.requestId);
  res.status(204).end();
});

authRouter.post('/reauth', requireAuth, async (req, res) => {
  const { password } = reauthSchema.parse(req.body);
  ok(res, await service.reauth(currentUser(res), password, res.locals.requestId));
});

authRouter.get('/me', requireAuth, async (_req, res) => {
  ok(res, await service.me(currentUser(res)));
});