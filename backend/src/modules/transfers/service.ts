import { randomUUID } from 'node:crypto';
import { writeAudit } from '../../audit';
import { pool, withTransaction } from '../../db';
import { AppError } from '../../http';
import { sha256 } from '../auth/crypto';
import type { AuthUser } from '../auth/service';
import * as repo from './repository';
import type { CreateTransferInput } from './schema';

const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);

export function toTransfer(t: repo.TransferRow) {
  return {
    id: t.id,
    status: t.status,
    fromWalletId: t.from_account_id,
    toWalletId: t.to_account_id,
    amount: t.amount,
    currency: t.currency,
    description: t.description,
    failureReason: t.failure_reason,
    ledgerTransactionId: t.ledger_transaction_id,
    reversalTransactionId: t.reversal_transaction_id,
    reversalReason: t.reversal_reason,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
    simulated: true,
  };
}

type StoredResponse = { status: number; body: Record<string, unknown> };
export type TransferResult = StoredResponse & { replayed: boolean };

/**
 * Creates a transfer. Everything happens in ONE database transaction:
 * idempotency claim -> validation -> wallet locks -> balance check -> ledger posting
 * -> transfer record -> audit -> stored response.
 */
export async function createTransfer(
  user: AuthUser,
  input: CreateTransferInput,
  idempotencyKey: string,
  requestId: string,
): Promise<TransferResult> {
  if (user.role !== 'customer' || !user.customerId) {
    throw new AppError(403, 'FORBIDDEN', 'Only customers can send transfers');
  }
  const customerId = user.customerId;
  const requestHash = sha256(
    JSON.stringify([input.fromWalletId, input.beneficiaryId, input.amount, input.description ?? null]),
  );

  return withTransaction(async (c) => {
    // 1. Idempotency: claim the key, or replay the stored response.
    if (!(await repo.claimIdempotencyKey(c, user.id, idempotencyKey, requestHash))) {
      const prev = await repo.findIdempotencyRecord(c, user.id, idempotencyKey);
      if (!prev || prev.request_hash !== requestHash) {
        throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request');
      }
      if (prev.response_status === null || prev.response_body === null) {
        throw new AppError(409, 'REQUEST_IN_PROGRESS', 'The original request is still being processed');
      }
      return { status: prev.response_status, body: prev.response_body, replayed: true };
    }

    // 2. Validate the source wallet and the beneficiary.
    const from = await repo.findCustomerWallet(c, input.fromWalletId);
    if (!from || from.customer_id !== customerId) throw notFound('Wallet');
    const to = await repo.findBeneficiaryAccount(c, customerId, input.beneficiaryId);
    if (!to) throw notFound('Beneficiary');
    if (from.status !== 'active' || to.status !== 'active') {
      throw new AppError(422, 'ACCOUNT_INACTIVE', 'One of the wallets is not active');
    }
    if (from.currency !== to.currency) {
      throw new AppError(422, 'CURRENCY_MISMATCH', 'Both wallets must use the same currency');
    }

    // 3. Lock both wallets (fixed order), then check the AVAILABLE balance.
    await repo.lockAccounts(c, [from.id, to.account_id]);
    const available = await repo.availableBalance(c, from.id);

    const transferId = randomUUID();
    const base = {
      id: transferId,
      customerId,
      fromAccountId: from.id,
      toAccountId: to.account_id,
      amount: input.amount,
      currency: from.currency,
      description: input.description ?? null,
    };

    let response: StoredResponse;
    if (available < BigInt(input.amount)) {
      // Failed transfers are recorded too, so they appear in history and audit.
      await repo.insertTransfer(c, { ...base, status: 'failed', failureReason: 'insufficient_funds', ledgerTransactionId: null });
      response = {
        status: 422,
        body: { error: { code: 'INSUFFICIENT_FUNDS', message: 'Insufficient available balance', details: { transferId } } },
      };
    } else {
      // 4. Double-entry: debit the sender's wallet, credit the recipient's wallet.
      const ledgerTxId = await repo.postLedgerMovement(c, {
        type: 'transfer',
        idempotencyKey: `transfer:${transferId}`,
        description: input.description ?? null,
        debitAccountId: from.id,
        creditAccountId: to.account_id,
        amount: input.amount,
        currency: from.currency,
      });
      const t = await repo.insertTransfer(c, { ...base, status: 'completed', failureReason: null, ledgerTransactionId: ledgerTxId });
      response = { status: 201, body: { data: toTransfer(t) } };
    }

    await writeAudit(c, {
      actorType: 'customer', actorId: user.id,
      action: response.status === 201 ? 'transfer.completed' : 'transfer.failed',
      entityType: 'transfer', entityId: transferId, requestId,
      metadata: { amount: input.amount },
    });

    // 5. Store the response so a retry with the same key gets exactly the same answer.
    await repo.saveIdempotencyResponse(c, user.id, idempotencyKey, response.status, response.body);
    return { ...response, replayed: false };
  });
}

export async function getTransfer(user: AuthUser, transferId: string) {
  const t = await repo.findTransfer(pool, transferId);
  if (!t || (user.role === 'customer' && user.customerId !== t.customer_id)) throw notFound('Transfer');
  return toTransfer(t);
}

/** Finance admin reversal: a NEW ledger transaction moves the money back (the original is never edited). */
export async function reverseTransfer(user: AuthUser, transferId: string, reason: string, requestId: string) {
  return withTransaction(async (c) => {
    const t = await repo.findTransfer(c, transferId, true);
    if (!t) throw notFound('Transfer');
    if (t.status !== 'completed') {
      throw new AppError(409, 'INVALID_STATE', `Only completed transfers can be reversed (current: ${t.status})`);
    }

    await repo.lockAccounts(c, [t.from_account_id, t.to_account_id]);
    if ((await repo.availableBalance(c, t.to_account_id)) < BigInt(t.amount)) {
      throw new AppError(422, 'REVERSAL_INSUFFICIENT_FUNDS', 'The recipient no longer has enough balance to reverse this transfer');
    }

    const reversalTxId = await repo.postLedgerMovement(c, {
      type: 'reversal',
      idempotencyKey: `reversal:${t.id}`,
      reversesId: t.ledger_transaction_id,
      description: reason,
      debitAccountId: t.to_account_id,
      creditAccountId: t.from_account_id,
      amount: t.amount,
      currency: t.currency,
    });
    const updated = await repo.markReversed(c, t.id, reversalTxId, user.id, reason);

    await writeAudit(c, {
      actorType: 'staff', actorId: user.id, action: 'transfer.reversed',
      entityType: 'transfer', entityId: t.id, requestId, metadata: { reason },
    });
    return toTransfer(updated);
  });
}