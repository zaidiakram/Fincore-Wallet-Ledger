import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { pool } from '../src/db';
import { errorHandler, ok, requestContext } from '../src/http';
import { hashPassword } from '../src/modules/auth/crypto';
import { assertCanAccessCustomer, requireAuth, requireRole, requireStepUp } from '../src/modules/auth/middleware';
import type { Role } from '../src/modules/auth/schema';

const app = createApp();
const API = '/api/v1/auth';
const PASSWORD = 'Test-Password-123';

afterAll(() => pool.end());

// ---------- helpers ----------
const uniqueEmail = () => `user_${randomUUID()}@example.test`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function registerCustomer() {
  const email = uniqueEmail();
  const res = await request(app).post(`${API}/register`).send({ fullName: 'Test Customer', email, password: PASSWORD });
  expect(res.status).toBe(201);
  return { email, user: res.body.data as { id: string; customerId: string } };
}

async function createStaff(role: Exclude<Role, 'customer'>) {
  const email = uniqueEmail();
  await pool.query(`INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3)`, [
    email, await hashPassword(PASSWORD), role,
  ]);
  return email;
}

async function startLogin(email: string) {
  const res = await request(app).post(`${API}/login`).send({ email, password: PASSWORD });
  expect(res.status).toBe(200);
  return res.body.data as { challengeId: string; devCode: string };
}

const verify = (challengeId: string, code: string) =>
  request(app).post(`${API}/mfa/verify`).send({ challengeId, code });

async function login(email: string) {
  const { challengeId, devCode } = await startLogin(email);
  const res = await verify(challengeId, devCode);
  expect(res.status).toBe(200);
  return res.body.data as { accessToken: string; refreshToken: string; user: { id: string } };
}

async function auditCount(action: string, column: 'entity_id' | 'actor_id', value: string) {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM audit_log WHERE action = $1 AND ${column} = $2`,
    [action, value],
  );
  return rows[0].n as number;
}

// ---------- registration ----------
describe('registration', () => {
  it('creates a customer user and stores only a password hash', async () => {
    const { email, user } = await registerCustomer();
    const { rows } = await pool.query('SELECT password_hash, role FROM users WHERE id = $1', [user.id]);
    expect(rows[0].role).toBe('customer');
    expect(rows[0].password_hash).toMatch(/^scrypt\$/);
    expect(rows[0].password_hash).not.toContain(PASSWORD);
    expect(user.customerId).toBeTruthy();
    expect(email).toContain('@');
  });

  it('rejects a duplicate email (case-insensitive) with 409', async () => {
    const { email } = await registerCustomer();
    const res = await request(app).post(`${API}/register`)
      .send({ fullName: 'Copy', email: email.toUpperCase(), password: PASSWORD });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('rejects a weak password with a validation error', async () => {
    const res = await request(app).post(`${API}/register`)
      .send({ fullName: 'Weak', email: uniqueEmail(), password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

// ---------- login and MFA ----------
describe('login and MFA', () => {
  it('gives the same error for a wrong password and an unknown email, and audits it', async () => {
    const { email } = await registerCustomer();
    const wrong = await request(app).post(`${API}/login`).send({ email, password: 'Wrong-Password-1' });
    const unknown = await request(app).post(`${API}/login`).send({ email: uniqueEmail(), password: PASSWORD });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error).toEqual(unknown.body.error);
    expect(await auditCount('auth.login_failed', 'entity_id', email)).toBe(1);
  });

  it('completes login with MFA and returns tokens that work on /me', async () => {
    const { email, user } = await registerCustomer();
    const tokens = await login(email);
    const me = await request(app).get(`${API}/me`).set(bearer(tokens.accessToken));
    expect(me.status).toBe(200);
    expect(me.body.data.id).toBe(user.id);
    expect(await auditCount('auth.login_succeeded', 'actor_id', user.id)).toBe(1);
  });

  it('locks the MFA challenge after 5 wrong codes', async () => {
    const { email } = await registerCustomer();
    const { challengeId, devCode } = await startLogin(email);
    const wrongCode = devCode === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      expect((await verify(challengeId, wrongCode)).status).toBe(401);
    }
    const locked = await verify(challengeId, devCode); // even the right code is refused now
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe('MFA_LOCKED');
  });

  it('does not allow an MFA code to be used twice', async () => {
    const { email } = await registerCustomer();
    const { challengeId, devCode } = await startLogin(email);
    expect((await verify(challengeId, devCode)).status).toBe(200);
    expect((await verify(challengeId, devCode)).status).toBe(401);
  });
});

// ---------- sessions ----------
describe('sessions, refresh and logout', () => {
  it('rejects requests without a token or with a fake token', async () => {
    expect((await request(app).get(`${API}/me`)).status).toBe(401);
    expect((await request(app).get(`${API}/me`).set(bearer('not-a-real-token'))).status).toBe(401);
  });

  it('rotates the refresh token, and reusing an old one ends all sessions', async () => {
    const { email } = await registerCustomer();
    const first = await login(email);

    const rotated = await request(app).post(`${API}/refresh`).send({ refreshToken: first.refreshToken });
    expect(rotated.status).toBe(200);
    expect(rotated.body.data.refreshToken).not.toBe(first.refreshToken);

    const reuse = await request(app).post(`${API}/refresh`).send({ refreshToken: first.refreshToken });
    expect(reuse.status).toBe(401);
    expect(reuse.body.error.code).toBe('SESSION_REVOKED');

    const me = await request(app).get(`${API}/me`).set(bearer(rotated.body.data.accessToken));
    expect(me.status).toBe(401);
  });

  it('logout immediately revokes both the access token and the refresh token', async () => {
    const { email } = await registerCustomer();
    const tokens = await login(email);

    const out = await request(app).post(`${API}/logout`).send({ refreshToken: tokens.refreshToken });
    expect(out.status).toBe(204);

    const me = await request(app).get(`${API}/me`).set(bearer(tokens.accessToken));
    expect(me.status).toBe(401);
    expect(me.body.error.code).toBe('SESSION_REVOKED');

    const again = await request(app).post(`${API}/refresh`).send({ refreshToken: tokens.refreshToken });
    expect(again.status).toBe(401);
  });

  it('re-authentication rejects a wrong password and issues a step-up token for the right one', async () => {
    const { email } = await registerCustomer();
    const tokens = await login(email);

    const bad = await request(app).post(`${API}/reauth`).set(bearer(tokens.accessToken)).send({ password: 'nope' });
    expect(bad.status).toBe(401);

    const good = await request(app).post(`${API}/reauth`).set(bearer(tokens.accessToken)).send({ password: PASSWORD });
    expect(good.status).toBe(200);
    expect(typeof good.body.data.stepUpToken).toBe('string');
  });
});

// ---------- authorization ----------
describe('authorization', () => {
  // Small test-only app that uses the real middleware.
  const guarded = express();
  guarded.use(requestContext);
  guarded.use(express.json());
  guarded.get('/finance-only', requireAuth, requireRole('finance_admin'), (_req, res) => ok(res, { ok: true }));
  guarded.post('/confirm-transfer', requireAuth, requireStepUp, (_req, res) => ok(res, { confirmed: true }));
  guarded.use(errorHandler);

  it('blocks a customer from a finance-only route and audits the denial', async () => {
    const { email, user } = await registerCustomer();
    const tokens = await login(email);
    const res = await request(guarded).get('/finance-only').set(bearer(tokens.accessToken));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(await auditCount('auth.access_denied', 'actor_id', user.id)).toBe(1);
  });

  it('allows a finance admin on the finance-only route', async () => {
    const tokens = await login(await createStaff('finance_admin'));
    const res = await request(guarded).get('/finance-only').set(bearer(tokens.accessToken));
    expect(res.status).toBe(200);
  });

  it('requires a step-up token from the same session for a sensitive action', async () => {
    const { email } = await registerCustomer();
    const sessionA = await login(email);
    const sessionB = await login(email);

    const noStepUp = await request(guarded).post('/confirm-transfer').set(bearer(sessionA.accessToken));
    expect(noStepUp.status).toBe(403);
    expect(noStepUp.body.error.code).toBe('STEP_UP_REQUIRED');

    const stepUp = (await request(app).post(`${API}/reauth`)
      .set(bearer(sessionA.accessToken)).send({ password: PASSWORD })).body.data.stepUpToken;

    const allowed = await request(guarded).post('/confirm-transfer')
      .set(bearer(sessionA.accessToken)).set('X-Step-Up-Token', stepUp);
    expect(allowed.status).toBe(200);

    const otherSession = await request(guarded).post('/confirm-transfer')
      .set(bearer(sessionB.accessToken)).set('X-Step-Up-Token', stepUp);
    expect(otherSession.status).toBe(403);

    const accessAsStepUp = await request(guarded).post('/confirm-transfer')
      .set(bearer(sessionA.accessToken)).set('X-Step-Up-Token', sessionA.accessToken);
    expect(accessAsStepUp.status).toBe(403);
  });

  it('lets a customer access only their own customer record (resource-level)', () => {
    const customer = { id: 'u1', role: 'customer' as const, customerId: 'c1', sessionId: 's1' };
    const support = { id: 'u2', role: 'support_agent' as const, customerId: null, sessionId: 's2' };
    expect(() => assertCanAccessCustomer(customer, 'c1')).not.toThrow();
    expect(() => assertCanAccessCustomer(customer, 'c2')).toThrowError('Customer not found');
    expect(() => assertCanAccessCustomer(support, 'c2')).not.toThrow();
  });
});


// ---------- operations access: audit trail ----------
describe('audit events endpoint (operations only)', () => {
  it('blocks customers', async () => {
    const { email } = await registerCustomer();
    const tokens = await login(email);
    const res = await request(app).get('/api/v1/audit-events').set(bearer(tokens.accessToken));
    expect(res.status).toBe(403);
  });

  it('lets a support agent read the audit trail with pagination', async () => {
    const tokens = await login(await createStaff('support_agent'));
    const page1 = await request(app).get('/api/v1/audit-events?limit=2').set(bearer(tokens.accessToken));
    expect(page1.status).toBe(200);
    expect(page1.body.data.items).toHaveLength(2);
    expect(page1.body.data.nextCursor).toBeTruthy();

    const page2 = await request(app)
      .get(`/api/v1/audit-events?limit=2&before=${page1.body.data.nextCursor}`)
      .set(bearer(tokens.accessToken));
    expect(page2.status).toBe(200);
    expect(page2.body.data.items[0].id).not.toBe(page1.body.data.items[0].id);
  });

  it('filters by action and rejects invalid query values', async () => {
    const tokens = await login(await createStaff('operations_analyst'));
    const filtered = await request(app)
      .get('/api/v1/audit-events?action=auth.login_succeeded&limit=5')
      .set(bearer(tokens.accessToken));
    expect(filtered.status).toBe(200);
    for (const item of filtered.body.data.items) expect(item.action).toBe('auth.login_succeeded');

    const bad = await request(app).get('/api/v1/audit-events?limit=5000').set(bearer(tokens.accessToken));
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
  });
});