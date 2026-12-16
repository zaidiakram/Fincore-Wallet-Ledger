// Money is whole paise as a string ("50000" = INR 500.00). Never a floating-point number.
// BigInt(...) instead of 100n literals: works with every TypeScript target the framework uses.
const ZERO = BigInt(0);
const HUNDRED = BigInt(100);

/** "10000050" -> "₹1,00,000.50" (Indian digit grouping). */
export function formatInr(paise: string | null | undefined): string {
  if (paise == null || !/^-?\d+$/.test(paise)) return '-';
  const n = BigInt(paise);
  const negative = n < ZERO;
  const abs = negative ? -n : n;
  const rupees = (abs / HUNDRED).toString();
  const fraction = (abs % HUNDRED).toString().padStart(2, '0');
  const grouped =
    rupees.length <= 3
      ? rupees
      : `${rupees.slice(0, -3).replace(/\B(?=(\d{2})+$)/g, ',')},${rupees.slice(-3)}`;
  return `${negative ? '-' : ''}₹${grouped}.${fraction}`;
}

/** What a person types ("500", "500.5", "500.50") -> paise as a string, or null if invalid or zero. */
export function rupeesToPaise(input: string): string | null {
  const value = input.trim();
  if (!/^\d{1,13}(\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const paise = BigInt(whole) * HUNDRED + BigInt(fraction.padEnd(2, '0'));
  return paise > ZERO ? paise.toString() : null;
}