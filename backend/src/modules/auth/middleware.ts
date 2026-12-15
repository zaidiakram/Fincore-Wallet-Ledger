import type { RequestHandler, Response } from 'express';
import { actorTypeFor, writeAudit } from '../../audit';
import { pool } from '../../db';
import { AppError } from '../../http';
import { isSessionActive } from './repository';
import type { Role } from './schema';
import { type AuthUser, verifyToken } from './service';

/** The logged-in user, set by requireAuth. */
export function currentUser(res: Response): AuthUser {
  const user = res.locals.user as AuthUser | undefined;
  if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Login required');
  return user;
}

/** Requires a valid access token for a session that is still active (not logged out). */
export const requireAuth: RequestHandler = async (req, res, next) => {
  const [scheme, token] = (req.header('authorization') ?? '').split(' ');
  if (scheme !== 'Bearer' || !token) throw new AppError(401, 'UNAUTHENTICATED', 'Missing access token');

  const claims = verifyToken(token);
  if (claims.typ !== 'access' || !claims.sub || !claims.sid) {
    throw new AppError(401, 'UNAUTHENTICATED', 'Invalid access token');
  }
  if (!(await isSessionActive(pool, claims.sid))) {
    throw new AppError(401, 'SESSION_REVOKED', 'Session has ended. Please log in again.');
  }

  res.locals.user = {
    id: claims.sub,
    role: claims.role as Role,
    customerId: (claims.customerId as string | null) ?? null,
    sessionId: claims.sid as string,
  } satisfies AuthUser;
  next();
};

/** Role-based access control. Denied attempts are written to the audit log. */
export function requireRole(...roles: Role[]): RequestHandler {
  return async (req, res, next) => {
    const user = currentUser(res);
    if (!roles.includes(user.role)) {
      await writeAudit(pool, {
        actorType: actorTypeFor(user.role), actorId: user.id, action: 'auth.access_denied',
        entityType: 'route', entityId: `${req.method} ${req.originalUrl}`,
        requestId: res.locals.requestId,
      });
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission for this action');
    }
    next();
  };
}

/** Sensitive actions (e.g. confirming a transfer) need a recent re-authentication. */
export const requireStepUp: RequestHandler = (req, res, next) => {
  const user = currentUser(res);
  const token = req.header('x-step-up-token');
  if (!token) throw new AppError(403, 'STEP_UP_REQUIRED', 'Please confirm your password to continue');

  let claims;
  try {
    claims = verifyToken(token);
  } catch {
    throw new AppError(403, 'STEP_UP_REQUIRED', 'Please confirm your password to continue');
  }
  if (claims.typ !== 'step_up' || claims.sub !== user.id || claims.sid !== user.sessionId) {
    throw new AppError(403, 'STEP_UP_REQUIRED', 'Please confirm your password to continue');
  }
  next();
};

/**
 * Resource-level authorization: a customer may only access their own customer record.
 * Returns 404 (not 403) so a customer cannot learn whether another customer exists.
 */
export function assertCanAccessCustomer(user: AuthUser, customerId: string): void {
  if (user.role === 'customer' && user.customerId !== customerId) {
    throw new AppError(404, 'NOT_FOUND', 'Customer not found');
  }
}