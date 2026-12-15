import { randomUUID } from 'node:crypto';
import { writeAudit } from '../../audit';
import { pool } from '../../db';
import { AppError } from '../../http';
import { getPaymentProvider } from '../../integrations/provider';
import { log } from '../../logger';
import { sha256 } from '../auth/crypto';
import type { AuthUser } from '../auth/service';
import * as repo from './repository';
import type { CreateTopUpInput } from './schema';

const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);

export function toPaymentIntent(r: repo.PaymentIntentRow) {
  return {
    id: r.id,
    status: r.status,
    walletId: r.wallet_id,
    amount: r.amount,
    currency: r.currency,
    provider: r.provider,
    checkoutUrl: r.checkout_url,
    failureReason: r.failure_reason,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    testMode: true, // simulated money only
  };
}

/**
 * Starts a wallet top-up.
 * 1) save the intent (pending) and COMMIT,  2) call the provider OUTSIDE any DB transaction,
 * 3) save the payment link. The wallet is credited later, only by a verified webhook (Part 2).
 */
export async function createTopUp(user: AuthUser, input: CreateTopUpInput, idempotencyKey: string, requestId: string) {
  if (user.role !== 'customer' || !user.customerId) {
    throw new AppError(403, 'FORBIDDEN', 'Only customers can add money');
  }
  const provider = getPaymentProvider(); // fail fast if payments are not configured

  const wallet = await repo.findCustomerWallet(pool, input.walletId);
  if (!wallet || wallet.customer_id !== user.customerId) throw notFound('Wallet');
  if (wallet.status !== 'active') throw new AppError(422, 'ACCOUNT_INACTIVE', 'Wallet is not active');

  const requestHash = sha256(JSON.stringify([input.walletId, input.amount]));
  const id = randomUUID();
  const created = await repo.insertIntent(pool, {
    id, customerId: user.customerId, walletId: wallet.id, amount: input.amount,
    currency: wallet.currency, provider: provider.name, idempotencyKey, requestHash,
  });

  // Same Idempotency-Key again: return what we already have, never create a second payment.
  if (!created) {
    const existing = await repo.findByIdempotencyKey(pool, user.customerId, idempotencyKey);
    if (!existing || existing.request_hash !== requestHash) {
      throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request');
    }
    return { data: toPaymentIntent(existing), replayed: true };
  }

  await writeAudit(pool, {
    actorType: 'customer', actorId: user.id, action: 'payment_intent.created',
    entityType: 'payment_intent', entityId: id, requestId, metadata: { amount: input.amount },
  });

  try {
    const link = await provider.createPaymentLink({
      referenceId: id,
      amountMinor: input.amount,
      currency: wallet.currency,
      description: `FinCore wallet top-up (test mode) ${id.slice(0, 8)}`,
    });
    const updated = await repo.attachProviderLink(pool, id, link.id, link.shortUrl);
    return { data: toPaymentIntent(updated ?? created), replayed: false };
  } catch (err) {
    log.warn('payment provider call failed', {
      requestId, paymentIntentId: id, error: err instanceof Error ? err.message : String(err),
    });
    await repo.markFailed(pool, id, 'provider_unavailable');
    throw new AppError(502, 'PROVIDER_UNAVAILABLE', 'The payment provider is not available. Please try again.', {
      paymentIntentId: id,
    });
  }
}

export async function getPaymentIntent(user: AuthUser, id: string) {
  const r = await repo.findIntent(pool, id);
  if (!r || (user.role === 'customer' && user.customerId !== r.customer_id)) throw notFound('Payment intent');
  return toPaymentIntent(r);
}