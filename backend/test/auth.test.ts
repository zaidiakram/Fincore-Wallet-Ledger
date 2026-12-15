import { afterAll, describe, expect, it } from 'vitest';
import { hashPassword, randomCode, randomToken, sha256, verifyPassword } from '../src/modules/auth/crypto';
import { createWallet, inTx, pool } from './helpers';

afterAll(() => pool.end());

describe('password hashing', () => {
  it('never stores the plain password and verifies correctly', async () => {
    const hash = await hashPassword('Correct-Horse-42');
    expect(hash).toMatch(/^scrypt\$/);
    expect(hash).not.toContain('Correct-Horse-42');
    expect(await verifyPassword('Correct-Horse-42', hash)).toBe(true);
    expect(await verifyPassword('wrong-password', hash)).toBe(false);
  });

  it('uses a random salt, so the same password gives different hashes', async () => {
    const a = await hashPassword('Same-Password-1');
    const b = await hashPassword('Same-Password-1');
    expect(a).not.toBe(b);
  });

  it('rejects a malformed stored hash safely', async () => {
    expect(await verifyPassword('anything', 'not-a-valid-hash')).toBe(false);
  });
});

describe('tokens and codes', () => {
  it('creates 6-digit MFA codes', () => {
    for (let i = 0; i < 20; i++) expect(randomCode()).toMatch(/^\d{6}$/);
  });

  it('creates long unique refresh tokens and stable hashes', () => {
    const t = randomToken();
    expect(t.length).toBeGreaterThanOrEqual(40);
    expect(randomToken()).not.toBe(t);
    expect(sha256(t)).toBe(sha256(t));
    expect(sha256(t)).not.toBe(t);
  });
});

describe('users table rules', () => {
  const insertUser = `INSERT INTO users (email, password_hash, role, customer_id) VALUES ($1, $2, $3, $4)`;

  it('rejects a plain-text password', async () => {
    await inTx(async (c) => {
      await expect(c.query(insertUser, ['staff@example.test', 'plain123', 'support_agent', null]))
        .rejects.toMatchObject({ code: '23514' });
    });
  });

  it('requires a customer user to be linked to a customer profile', async () => {
    await inTx(async (c) => {
      await expect(c.query(insertUser, ['cust@example.test', 'scrypt$x', 'customer', null]))
        .rejects.toMatchObject({ code: '23514' });
    });
  });

  it('does not allow a staff user to be linked to a customer profile', async () => {
    await inTx(async (c) => {
      await createWallet(c);
      const { rows } = await c.query('SELECT id FROM customers LIMIT 1');
      await expect(c.query(insertUser, ['ops@example.test', 'scrypt$x', 'operations_analyst', rows[0].id]))
        .rejects.toMatchObject({ code: '23514' });
    });
  });

  it('rejects an unknown role', async () => {
    await inTx(async (c) => {
      await expect(c.query(insertUser, ['x@example.test', 'scrypt$x', 'super_hacker', null]))
        .rejects.toMatchObject({ code: '23514' });
    });
  });

  it('treats emails case-insensitively (no duplicates)', async () => {
    await inTx(async (c) => {
      await c.query(insertUser, ['Admin@Example.test', 'scrypt$x', 'platform_admin', null]);
      await expect(c.query(insertUser, ['admin@example.test', 'scrypt$x', 'platform_admin', null]))
        .rejects.toMatchObject({ code: '23505' });
    });
  });
});