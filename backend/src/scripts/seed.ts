import { config } from '../config';
import { pool, withTransaction } from '../db';
import { hashPassword } from '../modules/auth/crypto';

// Demo users for local development and review. One per role. Never run in production.
const STAFF = [
  ['support@fincore.test', 'support_agent'],
  ['analyst@fincore.test', 'operations_analyst'],
  ['finance@fincore.test', 'finance_admin'],
  ['admin@fincore.test', 'platform_admin'],
] as const;
const CUSTOMER = { email: 'customer@fincore.test', fullName: 'Demo Customer' };

async function main() {
  if (config.env === 'production') throw new Error('Seeding demo users is disabled in production');
  const password = process.env.SEED_PASSWORD;
  if (!password || password.length < 12) throw new Error('Set SEED_PASSWORD (min 12 characters) in .env');

  const passwordHash = await hashPassword(password);

  await withTransaction(async (c) => {
    for (const [email, role] of STAFF) {
      await c.query(
        `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3)
         ON CONFLICT (lower(email)) DO NOTHING`,
        [email, passwordHash, role],
      );
    }

    const existing = await c.query('SELECT 1 FROM users WHERE lower(email) = lower($1)', [CUSTOMER.email]);
    if (existing.rows.length === 0) {
      const customer = await c.query<{ id: string }>(
        `INSERT INTO customers (full_name, email) VALUES ($1, $2) RETURNING id`,
        [CUSTOMER.fullName, CUSTOMER.email],
      );
      await c.query(
        `INSERT INTO users (email, password_hash, role, customer_id) VALUES ($1, $2, 'customer', $3)`,
        [CUSTOMER.email, passwordHash, customer.rows[0].id],
      );
    }
  });

  console.log('Seed complete. Users:', [...STAFF.map(([e]) => e), CUSTOMER.email].join(', '));
}

main()
  .catch((err) => {
    console.error('Seed failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());