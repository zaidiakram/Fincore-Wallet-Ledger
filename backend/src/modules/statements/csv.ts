import type { walletStatement } from './service';

type Statement = Awaited<ReturnType<typeof walletStatement>>;

/** "12345" paise -> "123.45" */
function inr(paise: string): string {
  const n = BigInt(paise);
  const abs = n < 0n ? -n : n;
  return `${n < 0n ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/** Quote every cell, and stop spreadsheets from running formulas (CSV injection). */
function cell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** Statement as CSV (UTF-8 with BOM so Excel shows it correctly). Amounts in INR. */
export function statementToCsv(s: Statement): string {
  const rows: string[][] = [
    ['date', 'type', 'description', 'direction', 'amount_inr', 'balance_after_inr', 'transaction_id'],
    [s.period.from, 'opening_balance', '', '', '', inr(s.openingBalance), ''],
    ...s.entries.map((e) => [
      new Date(e.createdAt).toISOString(), e.type, e.description ?? '', e.direction,
      inr(e.amount), inr(e.balanceAfter), e.transactionId,
    ]),
    [s.period.to, 'closing_balance', '', '', '', inr(s.closingBalance), ''],
  ];
  return '\uFEFF' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}