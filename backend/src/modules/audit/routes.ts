import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../../db';
import { ok } from '../../http';
import { requireAuth, requireRole } from '../auth/middleware';

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  before: z.coerce.number().int().positive().optional(), // cursor: show events older than this id
  action: z.string().max(100).optional(),
  entityType: z.string().max(100).optional(),
  entityId: z.string().max(200).optional(),
});

export const auditRouter = Router();

// Audit trail for operations staff only. Customers get 403.
auditRouter.get(
  '/',
  requireAuth,
  requireRole('support_agent', 'operations_analyst', 'finance_admin', 'platform_admin'),
  async (req, res) => {
    const q = querySchema.parse(req.query);

    const where: string[] = [];
    const params: unknown[] = [];
    const add = (column: string, value: unknown) => {
      params.push(value);
      where.push(`${column} $${params.length}`);
    };
    if (q.before) add('id <', q.before);
    if (q.action) add('action =', q.action);
    if (q.entityType) add('entity_type =', q.entityType);
    if (q.entityId) add('entity_id =', q.entityId);
    params.push(q.limit + 1);

    const { rows } = await pool.query(
      `SELECT id, occurred_at, actor_type, actor_id, action, entity_type, entity_id, request_id
       FROM audit_log
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY id DESC
       LIMIT $${params.length}`,
      params,
    );

    const hasMore = rows.length > q.limit;
    const items = rows.slice(0, q.limit);
    ok(res, { items, nextCursor: hasMore ? String(items[items.length - 1].id) : null });
  },
);