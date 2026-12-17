import jwt from 'jsonwebtoken';
import type { z } from 'zod';
import { actorTypeFor, writeAudit } from '../../audit';
import { config } from '../../config';
import { type Db, pool, withTransaction } from '../../db';
import { AppError } from '../../http';
import { hashPassword, randomCode, randomToken, sha256, verifyPassword } from './crypto';
import * as repo from './repository';
import type { loginSchema, mfaVerifySchema, refreshSchema, registerSchema, Role } from './schema';

export const ACCESS_TTL_SECONDS = 15 * 60;
export const STEP_UP_TTL_SECONDS = 5 * 60;
const REFRESH_TTL_DAYS = 7;
const MFA_TTL_SECONDS = 5 * 60;
const MFA_MAX_ATTEMPTS = 5;
const ISSUER = 'fincore';

export type AuthUser = { id: string; role: Role; customerId: string | null; sessionId: string };
type Tokens = { accessToken: string; refreshToken: string; tokenType: 'Bearer'; expiresIn: number };

// ---------- token helpers ----------
function sign(payload: object, subject: string, expiresIn: number): string {
  return jwt.sign(payload, config.jwtAccessSecret, { subject, expiresIn, issuer: ISSUER, algorithm: 'HS256' });
}

export function verifyToken(token: string): jwt.JwtPayload {
  try {
    const payload = jwt.verify(token, config.jwtAccessSecret, { issuer: ISSUER, algorithms: ['HS256'] });
    if (typeof payload === 'string') throw new Error('unexpected payload');
    return payload;
  } catch {
    throw new AppError(401, 'UNAUTHENTICATED', 'Invalid or expired token');
  }
}

async function startSession(db: Db, user: repo.UserRow): Promise<{ sessionId: string; tokens: Tokens }> {
  const refreshToken = randomToken();
  const sessionId = await repo.createSession(db, user.id, sha256(refreshToken), REFRESH_TTL_DAYS);
  const accessToken = sign(
    { typ: 'access', role: user.role, customerId: user.customer_id, sid: sessionId },
    user.id,
    ACCESS_TTL_SECONDS,
  );
  return { sessionId, tokens: { accessToken, refreshToken, tokenType: 'Bearer', expiresIn: ACCESS_TTL_SECONDS } };
}

function publicUser(u: repo.UserRow) {
  return { id: u.id, email: u.email, role: u.role, customerId: u.customer_id };
}

// Used when the email does not exist, so response time does not reveal it.
let dummyHash: Promise<string> | undefined;
function dummyPasswordHash(): Promise<string> {
  dummyHash ??= hashPassword('timing-protection-only');
  return dummyHash;
}

// ---------- register ----------
export async function register(input: z.infer<typeof registerSchema>, requestId: string) {
  const passwordHash = await hashPassword(input.password);
  try {
    const user = await withTransaction(async (c) => {
      const u = await repo.insertCustomerUser(c, { fullName: input.fullName, email: input.email, passwordHash });
      await writeAudit(c, {
        actorType: 'customer', actorId: u.id, action: 'auth.register',
        entityType: 'user', entityId: u.id, requestId,
      });
      return u;
    });
    return publicUser(user);
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
    }
    throw err;
  }
}

// ---------- login (step 1: password) ----------
export async function login(input: z.infer<typeof loginSchema>, requestId: string) {
  const user = await repo.findUserByEmail(pool, input.email);
  const valid = await verifyPassword(input.password, user?.password_hash ?? (await dummyPasswordHash()));

  if (!user || !valid || user.status !== 'active') {
    await writeAudit(pool, {
      actorType: 'system', action: 'auth.login_failed',
      entityType: 'user_login', entityId: input.email, requestId,
    });
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
  }

  const code = randomCode();
  const challengeId = await repo.createChallenge(pool, user.id, sha256(code), MFA_TTL_SECONDS);
  await writeAudit(pool, {
    actorType: actorTypeFor(user.role), actorId: user.id, action: 'auth.mfa_challenge_sent',
    entityType: 'user', entityId: user.id, requestId,
  });

  // MFA SIMULATION: outside production the code is returned so it can be tested.
  // In production it would be delivered by the SMS/email sandbox (A08).
  return {
    mfaRequired: true,
    challengeId,
    ...(config.env !== 'production' || config.demoShowMfaCode ? { devCode: code } : {}),
  };
}

// ---------- login (step 2: MFA code) ----------
type MfaOutcome =
  | { kind: 'invalid' }
  | { kind: 'locked' }
  | { kind: 'wrong' }
  | { kind: 'ok'; user: repo.UserRow; tokens: Tokens };

export async function verifyMfa(input: z.infer<typeof mfaVerifySchema>, requestId: string) {
  // Return an outcome instead of throwing inside the transaction,
  // so a failed attempt is still saved (COMMIT) and counted.
  const outcome = await withTransaction<MfaOutcome>(async (c) => {
    const ch = await repo.findChallengeForUpdate(c, input.challengeId);
    if (!ch || ch.consumed_at || ch.expires_at.getTime() < Date.now()) return { kind: 'invalid' };
    if (ch.attempts >= MFA_MAX_ATTEMPTS) return { kind: 'locked' };

    if (sha256(input.code) !== ch.code_hash) {
      await repo.incrementChallengeAttempts(c, ch.id);
      await writeAudit(c, {
        actorType: 'system', action: 'auth.mfa_failed',
        entityType: 'user', entityId: ch.user_id, requestId,
      });
      return { kind: 'wrong' };
    }

    await repo.consumeChallenge(c, ch.id);
    const user = await repo.findUserById(c, ch.user_id);
    if (!user || user.status !== 'active') return { kind: 'invalid' };

    const { sessionId, tokens } = await startSession(c, user);
    await writeAudit(c, {
      actorType: actorTypeFor(user.role), actorId: user.id, action: 'auth.login_succeeded',
      entityType: 'session', entityId: sessionId, requestId,
    });
    return { kind: 'ok', user, tokens };
  });

  if (outcome.kind === 'locked') throw new AppError(429, 'MFA_LOCKED', 'Too many attempts. Please log in again.');
  if (outcome.kind !== 'ok') throw new AppError(401, 'MFA_INVALID', 'Code is invalid or has expired');
  return { user: publicUser(outcome.user), ...outcome.tokens };
}

// ---------- refresh (rotation + reuse detection) ----------
type RefreshOutcome = { kind: 'invalid' } | { kind: 'reuse' } | { kind: 'ok'; tokens: Tokens };

export async function refresh(input: z.infer<typeof refreshSchema>, requestId: string) {
  const outcome = await withTransaction<RefreshOutcome>(async (c) => {
    const session = await repo.findSessionByTokenHash(c, sha256(input.refreshToken), true);
    if (!session) return { kind: 'invalid' };

    if (session.revoked_at) {
      // An old (already rotated) token was used again: treat as theft, end ALL sessions.
      await repo.revokeAllUserSessions(c, session.user_id, 'refresh_token_reuse');
      await writeAudit(c, {
        actorType: 'system', action: 'auth.refresh_reuse_detected',
        entityType: 'user', entityId: session.user_id, requestId,
      });
      return { kind: 'reuse' };
    }
    if (session.expires_at.getTime() < Date.now()) return { kind: 'invalid' };

    const user = await repo.findUserById(c, session.user_id);
    if (!user || user.status !== 'active') return { kind: 'invalid' };

    const next = await startSession(c, user);
    await repo.revokeSession(c, session.id, 'rotated', next.sessionId);
    await writeAudit(c, {
      actorType: actorTypeFor(user.role), actorId: user.id, action: 'auth.refreshed',
      entityType: 'session', entityId: next.sessionId, requestId,
    });
    return { kind: 'ok', tokens: next.tokens };
  });

  if (outcome.kind === 'reuse') throw new AppError(401, 'SESSION_REVOKED', 'Session has ended. Please log in again.');
  if (outcome.kind === 'invalid') throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired');
  return outcome.tokens;
}

// ---------- logout ----------
export async function logout(input: z.infer<typeof refreshSchema>, requestId: string): Promise<void> {
  const session = await repo.findSessionByTokenHash(pool, sha256(input.refreshToken));
  if (!session || session.revoked_at) return; // already logged out: nothing to do
  await repo.revokeSession(pool, session.id, 'logout');
  await writeAudit(pool, {
    actorType: 'system', actorId: session.user_id, action: 'auth.logout',
    entityType: 'session', entityId: session.id, requestId,
  });
}

// ---------- sensitive-action re-authentication ----------
export async function reauth(user: AuthUser, password: string, requestId: string) {
  const row = await repo.findUserById(pool, user.id);
  const valid = row ? await verifyPassword(password, row.password_hash) : false;

  await writeAudit(pool, {
    actorType: actorTypeFor(user.role), actorId: user.id,
    action: valid ? 'auth.reauth_succeeded' : 'auth.reauth_failed',
    entityType: 'session', entityId: user.sessionId, requestId,
  });
  if (!valid) throw new AppError(401, 'INVALID_CREDENTIALS', 'Password is incorrect');

  const stepUpToken = sign({ typ: 'step_up', sid: user.sessionId }, user.id, STEP_UP_TTL_SECONDS);
  return { stepUpToken, expiresIn: STEP_UP_TTL_SECONDS };
}

// ---------- current user ----------
export async function me(user: AuthUser) {
  const row = await repo.findUserById(pool, user.id);
  if (!row) throw new AppError(404, 'NOT_FOUND', 'User not found');
  return publicUser(row);
}