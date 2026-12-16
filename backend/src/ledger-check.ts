import type { Db } from './db';

export type LedgerCheck = {
  balanced: boolean;
  totalsByCurrency: Array<{ currency: string; debits: string; credits: string }>;
  unbalancedTransactions: Array<{ transactionId: string; currency: string; debits: string; credits: string }>;
};

/** The ledger invariant: in every currency, and inside every transaction, debits equal credits. */
export async function checkLedger(db: Db): Promise<LedgerCheck> {
  const totals = await db.query<{ currency: string; debits: string; credits: string }>(
    `SELECT currency,
            COALESCE(SUM(amount) FILTER (WHERE direction = 'debit'), 0)::text  AS debits,
            COALESCE(SUM(amount) FILTER (WHERE direction = 'credit'), 0)::text AS credits
     FROM ledger_entries GROUP BY currency ORDER BY currency`,
  );
  const unbalanced = await db.query<{ transaction_id: string; currency: string; debits: string; credits: string }>(
    `SELECT transaction_id, currency,
            COALESCE(SUM(amount) FILTER (WHERE direction = 'debit'), 0)::text  AS debits,
            COALESCE(SUM(amount) FILTER (WHERE direction = 'credit'), 0)::text AS credits
     FROM ledger_entries
     GROUP BY transaction_id, currency
     HAVING COALESCE(SUM(amount) FILTER (WHERE direction = 'debit'), 0)
         <> COALESCE(SUM(amount) FILTER (WHERE direction = 'credit'), 0)
     LIMIT 100`,
  );
  const totalsByCurrency = totals.rows;
  return {
    balanced: unbalanced.rows.length === 0 && totalsByCurrency.every((t) => t.debits === t.credits),
    totalsByCurrency,
    unbalancedTransactions: unbalanced.rows.map((r) => ({
      transactionId: r.transaction_id, currency: r.currency, debits: r.debits, credits: r.credits,
    })),
  };
}