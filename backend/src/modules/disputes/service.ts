import { writeAudit } from '../../audit';
import { pool, withTransaction } from '../../db';
import { AppError } from '../../http';
import type { AuthUser } from '../auth/service';
import * as repo from './repository';
import type { ListDisputesQuery, OpenDisputeInput, ResolveDisputeInput } from './schema';

const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);

export function toDispute(r: repo.DisputeRow) {
  return {
    id: r.id,
    status: r.status,
    walletId: r.wallet_id,
    transactionId: r.ledger_transaction_id,
    reason: r.reason,
    resolutionNote: r.resolution_note,
    resolvedBy: r.resolved_by,
    resolvedAt: r.resolved_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** A customer opens a dispute about a transaction on their own wallet. No money moves. */
export async function openDispute(user: AuthUser, input: OpenDisputeInput, requestId: string) {
  const customerId = user.customerId;
  if (user.role !== 'customer' || !customerId) {
    throw new AppError(403, 'FORBIDDEN', 'Only customers can open disputes');
  }
  return withTransaction(async (c) => {
    const wallet = await repo.findCustomerWallet(c, input.walletId);
    if (!wallet || wallet.customer_id !== customerId) throw notFound('Wallet');
    if (!(await repo.transactionTouchesWallet(c, input.transactionId, wallet.id))) throw notFound('Transaction');

    let row: repo.DisputeRow;
    try {
      row = await repo.insertDispute(c, {
        customerId, walletId: wallet.id, transactionId: input.transactionId, reason: input.reason,
      });
    } catch (err) {
      // Partial unique index: one open dispute per transaction.
      if ((err as { code?: string }).code === '23505') {
        throw new AppError(409, 'DISPUTE_ALREADY_OPEN', 'This transaction already has an open dispute');
      }
      throw err;
    }
    await writeAudit(c, {
      actorType: 'customer', actorId: user.id, action: 'dispute.opened', entityType: 'dispute',
      entityId: row.id, requestId, metadata: { transactionId: input.transactionId },
    });
    return toDispute(row);
  });
}

export async function getDispute(user: AuthUser, id: string) {
  const r = await repo.findDispute(pool, id);
  if (!r || (user.role === 'customer' && user.customerId !== r.customer_id)) throw notFound('Dispute');
  return toDispute(r);
}

/** Customers see only their own disputes; staff see all. */
export async function listDisputes(user: AuthUser, q: ListDisputesQuery) {
  let customerId: string | undefined;
  if (user.role === 'customer') {
    if (!user.customerId) throw new AppError(403, 'FORBIDDEN', 'No customer profile');
    customerId = user.customerId;
  }
  const rows = await repo.listDisputes(pool, { customerId, status: q.status, limit: q.limit + 1, afterId: q.cursor });
  const page = rows.slice(0, q.limit);
  return { items: page.map(toDispute), nextCursor: rows.length > q.limit ? page[page.length - 1].id : null };
}

/** Support agent or finance admin closes an open dispute. */
export async function resolveDispute(user: AuthUser, id: string, input: ResolveDisputeInput, requestId: string) {
  return withTransaction(async (c) => {
    const r = await repo.findDispute(c, id, true);
    if (!r) throw notFound('Dispute');
    if (r.status !== 'open') {
      throw new AppError(409, 'INVALID_STATE', `Only open disputes can be closed (current: ${r.status})`);
    }
    const updated = await repo.closeDispute(c, { id, outcome: input.outcome, note: input.note, userId: user.id });
    await writeAudit(c, {
      actorType: 'staff', actorId: user.id, action: `dispute.${input.outcome}`, entityType: 'dispute',
      entityId: id, requestId, metadata: { outcome: input.outcome },
    });
    return toDispute(updated!);
  });
}