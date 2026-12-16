import { z } from 'zod';

export const MAX_STATEMENT_DAYS = 366;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** "2026-02-30" matches the pattern but is not a real day. */
function isRealDate(v: string): boolean {
  if (!DATE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

const day = z.string().refine(isRealDate, 'Use a real date in the format YYYY-MM-DD');

const daysInclusive = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;

export const statementQuery = z
  .object({ from: day, to: day, format: z.enum(['json', 'csv']).default('json') })
  // Guarded: these run only when both dates are valid.
  .refine((q) => !isRealDate(q.from) || !isRealDate(q.to) || q.from <= q.to, {
    message: '"from" must be on or before "to"',
    path: ['from'],
  })
  .refine((q) => !isRealDate(q.from) || !isRealDate(q.to) || daysInclusive(q.from, q.to) <= MAX_STATEMENT_DAYS, {
    message: `A statement can cover at most ${MAX_STATEMENT_DAYS} days`,
    path: ['to'],
  });
export type StatementQuery = z.infer<typeof statementQuery>;

export const statementParams = z.object({ walletId: z.string().uuid() });