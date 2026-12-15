import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app';
import { pool } from '../src/db';
import { hashPassword } from '../src/modules/auth/crypto';
import type { Role } from '../src/modules/auth/schema';

export const app = createApp();
export const PASSWORD = 'Test-Password-123';
export const uniqueEmail = () => `user_${randomUUID()}@example.test`;
export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

function expectStatus(res: request.Response, status: number) {
  if (res.status !== status) {
    throw new Error(`Expected HTTP ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
}

export async function registerCustomer() {
  const email = uniqueEmail();
  const res = await request(app)
    .post('/api/v1/auth/register')
    .send({ fullName: 'Test Customer', email, password: PASSWORD });
  expectStatus(res, 201);
  return { email, user: res.body.data as { id: string; customerId: string } };
}

export async function createStaff(role: Exclude<Role, 'customer'>) {
  const email = uniqueEmail();
  await pool.query(`INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3)`, [
    email, await hashPassword(PASSWORD), role,
  ]);
  return email;
}

export async function login(email: string) {
  const step1 = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD });
  expectStatus(step1, 200);
  const step2 = await request(app)
    .post('/api/v1/auth/mfa/verify')
    .send({ challengeId: step1.body.data.challengeId, code: step1.body.data.devCode });
  expectStatus(step2, 200);
  return step2.body.data as { accessToken: string; refreshToken: string };
}

/** A logged-in customer who already has an INR wallet. */
export async function customerWithWallet() {
  const { email, user } = await registerCustomer();
  const tokens = await login(email);
  const res = await request(app)
    .post(`/api/v1/customers/${user.customerId}/wallets`)
    .set(bearer(tokens.accessToken))
    .send({ currency: 'INR' });
  expectStatus(res, 201);
  return {
    user,
    token: tokens.accessToken,
    wallet: res.body.data as { id: string; accountNumber: string },
  };
}