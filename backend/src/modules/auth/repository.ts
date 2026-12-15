import type { Db } from '../../db';
import type { Role } from './schema';

export type UserRow = {
  id: string;
  email: string;
  password_hash: string;
  role: Role;
  customer_id: string | null;
  status: 'active' | 'disabled';
};

export type ChallengeRow = {
  id: string;
  user_id: string;
  code_hash: string;
  attempts: number;
  expires_at: Date;
  consumed_at: Date | null;
};

export type SessionRow = {
  id: string;
  user_id: string;
  expires_at: Date;
  revoked_at: Date | null;
};

const USER_COLUMNS = 'id, email, password_hash, role, customer_id, status';

// ---------- users ----------
export async function findUserByEmail(db: Db, email: string): Promise<UserRow | undefined> {
  const { rows } = await db.query<UserRow>(
    `SELECT ${USER_COLUMNS} FROM users WHERE lower(email) = lower($1)`,
    [email],
  );
  return rows[0];
}

export async function findUserById(db: Db, id: string): Promise<UserRow | undefined> {
  const { rows } = await db.query<UserRow>(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [id]);
  return rows[0];
}

/** Creates a customer profile and its login user together. */
export async function insertCustomerUser(
  db: Db,
  input: { fullName: string; email: string; passwordHash: string },
): Promise<UserRow> {
  const customer = await db.query<{ id: string }>(
    `INSERT INTO customers (full_name, email) VALUES ($1, $2) RETURNING id`,
    [input.fullName, input.email],
  );
  const { rows } = await db.query<UserRow>(
    `INSERT INTO users (email, password_hash, role, customer_id)
     VALUES ($1, $2, 'customer', $3) RETURNING ${USER_COLUMNS}`,
    [input.email, input.passwordHash, customer.rows[0].id],
  );
  return rows[0];
}

// ---------- MFA challenges ----------
export async function createChallenge(db: Db, userId: string, codeHash: string, ttlSeconds: number): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO mfa_challenges (user_id, code_hash, expires_at)
     VALUES ($1, $2, now() + make_interval(secs => $3)) RETURNING id`,
    [userId, codeHash, ttlSeconds],
  );
  return rows[0].id;
}

export async function findChallengeForUpdate(db: Db, id: string): Promise<ChallengeRow | undefined> {
  const { rows } = await db.query<ChallengeRow>(
    `SELECT id, user_id, code_hash, attempts, expires_at, consumed_at
     FROM mfa_challenges WHERE id = $1 FOR UPDATE`,
    [id],
  );
  return rows[0];
}

export async function incrementChallengeAttempts(db: Db, id: string): Promise<void> {
  await db.query(`UPDATE mfa_challenges SET attempts = attempts + 1 WHERE id = $1`, [id]);
}

export async function consumeChallenge(db: Db, id: string): Promise<void> {
  await db.query(`UPDATE mfa_challenges SET consumed_at = now() WHERE id = $1`, [id]);
}

// ---------- sessions ----------
export async function createSession(db: Db, userId: string, tokenHash: string, ttlDays: number): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO sessions (user_id, refresh_token_hash, expires_at)
     VALUES ($1, $2, now() + make_interval(days => $3)) RETURNING id`,
    [userId, tokenHash, ttlDays],
  );
  return rows[0].id;
}

export async function findSessionByTokenHash(db: Db, tokenHash: string, forUpdate = false): Promise<SessionRow | undefined> {
  const { rows } = await db.query<SessionRow>(
    `SELECT id, user_id, expires_at, revoked_at FROM sessions
     WHERE refresh_token_hash = $1${forUpdate ? ' FOR UPDATE' : ''}`,
    [tokenHash],
  );
  return rows[0];
}

export async function revokeSession(db: Db, id: string, reason: string, replacedBy: string | null = null): Promise<void> {
  await db.query(
    `UPDATE sessions SET revoked_at = now(), revoked_reason = $2, replaced_by = $3
     WHERE id = $1 AND revoked_at IS NULL`,
    [id, reason, replacedBy],
  );
}

export async function revokeAllUserSessions(db: Db, userId: string, reason: string): Promise<void> {
  await db.query(
    `UPDATE sessions SET revoked_at = now(), revoked_reason = $2
     WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId, reason],
  );
}

export async function isSessionActive(db: Db, id: string): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT 1 FROM sessions WHERE id = $1 AND revoked_at IS NULL AND expires_at > now()`,
    [id],
  );
  return rows.length > 0;
}