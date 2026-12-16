import { withTransaction } from '../../db';
import { AppError } from '../../http';
import { assertCanAccessCustomer } from '../auth/middleware';
import type { AuthUser } from '../auth/service';
import * as repo from './repository';
import type { StatementQuery } from './schema';

export const MAX_STATEMENT_ENTRIES = 2000;

/** Opening balance, every entry with a running balance, totals and closing balance for one period. */
export async function walletStatement(user: AuthUser, walletId: string, q: StatementQuery) {
  return withTransaction(async (c) => {
    // One consistent snapshot: the opening balance and the entries always add up.
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');

    const wallet = await repo.findWallet(c, walletId);
    if (!wallet) throw new AppError(404, 'NOT_FOUND', 'Wallet not found');
    assertCanAccessCustomer(user, wallet.customer_id);

    const opening = await repo.balanceBefore(c, wallet.id, q.from);
    const rows = await repo.entriesBetween(c, wallet.id, q.from, q.to, MAX_STATEMENT_ENTRIES + 1);
    if (rows.length > MAX_STATEMENT_ENTRIES) {
      throw new AppError(422, 'STATEMENT_TOO_LARGE', `More than ${MAX_STATEMENT_ENTRIES} entries; please choose a shorter period`);
    }

    let balance = opening;
    let credits = 0n;
    let debits = 0n;
    const entries = rows.map((r) => {
      const amount = BigInt(r.amount);
      if (r.direction === 'credit') {
        credits += amount;
        balance += amount;
      } else {
        debits += amount;
        balance -= amount;
      }
      return {
        entryId: r.id,
        transactionId: r.transaction_id,
        type: r.type,
        description: r.description,
        direction: r.direction,
        amount: r.amount,
        balanceAfter: balance.toString(),
        createdAt: r.created_at,
      };
    });

    return {
      walletId: wallet.id,
      accountNumber: wallet.account_number,
      currency: wallet.currency,
      period: { from: q.from, to: q.to, timezone: 'Asia/Kolkata' },
      openingBalance: opening.toString(),
      totalCredits: credits.toString(),
      totalDebits: debits.toString(),
      closingBalance: balance.toString(),
      entries,
      testMode: true, // simulated money only
    };
  });
}