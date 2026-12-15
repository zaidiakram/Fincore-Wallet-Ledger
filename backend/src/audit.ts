import type { Db } from './db';

export type AuditEvent = {
  actorType: 'customer' | 'staff' | 'system';
  actorId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  requestId?: string;
  metadata?: Record<string, unknown>;
};

export function actorTypeFor(role: string): 'customer' | 'staff' {
  return role === 'customer' ? 'customer' : 'staff';
}

/** Appends one row to the append-only audit log. Never put passwords or tokens in metadata. */
export async function writeAudit(db: Db, e: AuditEvent): Promise<void> {
  await db.query(
    `INSERT INTO audit_log (actor_type, actor_id, action, entity_type, entity_id, request_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [e.actorType, e.actorId ?? null, e.action, e.entityType, e.entityId, e.requestId ?? null, JSON.stringify(e.metadata ?? {})],
  );
}