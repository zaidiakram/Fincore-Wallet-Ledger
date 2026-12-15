import { z } from 'zod';
import { writeAudit } from '../../audit';
import { withTransaction } from '../../db';
import { AppError } from '../../http';
import { getPaymentProvider } from '../../integrations/provider';
import { log } from '../../logger';
import type { AuthUser } from '../auth/service';
import { availableBalance, lockAccounts, postLedgerMovement } from '../transfers/repository';
import * as repo from './repository';
import { toPaymentIntent } from './service';

export const refundSchema = z.object({ reason: z.string().trim().min(3).max(200) });

/**
 * Refunds a succeeded top-up (finance_admin + step-up only).
 * One DB transaction: lock wallet -> check balance -> provider refund -> ledger 'refund' entry -> intent 'refunded'.
 * If the provider fails, everything rolls back. The ledger key refund:<id> makes a double refund impossible.
 */
export async function refundTopUp(user: AuthUser, id: string, reason: string, requestId: string) {
  const provider = getPaymentProvider();
  if (!provider.refundPayment) {
    throw new AppError(503, 'REFUNDS_DISABLED', 'This payment provider does not support refunds');
  }

  return withTransaction(async (c) => {
    const { rows } = await c.query<{
      status: string; wallet_id: string; amount: string; currency: string; provider_payment_id: string | null;
    }>(
      `SELECT status, wallet_id, amount, currency, provider_payment_id FROM payment_intents WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const intent = rows[0];
    if (!intent) throw new AppError(404, 'NOT_FOUND', 'Payment intent not found');
    if (intent.status !== 'succeeded' || !intent.provider_payment_id) {
      throw new AppError(409, 'INVALID_STATE', `Only succeeded payments can be refunded (current: ${intent.status})`);
    }

    // The customer may already have spent the money.
    await lockAccounts(c, [intent.wallet_id]);
    if ((await availableBalance(c, intent.wallet_id)) < BigInt(intent.amount)) {
      throw new AppError(422, 'REFUND_INSUFFICIENT_FUNDS', 'The wallet no longer holds this money, so it cannot be refunded');
    }
    let refund;
    try {
      refund = await provider.refundPayment!({
        paymentId: intent.provider_payment_id, amountMinor: intent.amount, paymentIntentId: id,
      });
    } catch (err) {
      log.warn('refund provider call failed', { requestId, paymentIntentId: id, error: err instanceof Error ? err.message : String(err) });
      throw new AppError(502, 'PROVIDER_UNAVAILABLE', 'The payment provider is not available. Please try again.');
    }

    const settlement = await c.query<{ id: string }>(`SELECT id FROM ledger_accounts WHERE code = $1`, [
      `SYS_SETTLEMENT_${intent.currency}`,
    ]);
    // Opposite of the top-up: money leaves the wallet and goes back out through settlement.
    const ledgerTxId = await postLedgerMovement(c, {
      type: 'refund',
      idempotencyKey: `refund:${id}`,
      description: reason,
      debitAccountId: intent.wallet_id,
      creditAccountId: settlement.rows[0].id,
      amount: intent.amount,
      currency: intent.currency,
    });
    await c.query(
      `UPDATE payment_intents
       SET status = 'refunded', provider_refund_id = $2, refund_ledger_transaction_id = $3,
           refund_reason = $4, refunded_by = $5, refunded_at = now()
       WHERE id = $1`,
      [id, refund.id, ledgerTxId, reason, user.id],
    );
    await writeAudit(c, {
      actorType: 'staff', actorId: user.id, action: 'payment_intent.refunded', entityType: 'payment_intent',
      entityId: id, requestId, metadata: { reason, amount: intent.amount, providerRefundId: refund.id },
    });
    return toPaymentIntent((await repo.findIntent(c, id))!);
  });
}