import { z } from 'zod';

export const MIN_TOPUP_MINOR = 100n; // INR 1
export const MAX_TOPUP_MINOR = 10_000_000n; // INR 1,00,000
const AMOUNT_FORMAT = /^[1-9]\d{0,15}$/;

export const createTopUpSchema = z.object({
  walletId: z.string().uuid(),
  amount: z
    .string()
    .regex(AMOUNT_FORMAT, 'Amount must be a positive whole number of paise, e.g. "50000"')
    // Guarded: Zod 4 runs every check, so never call BigInt() on invalid text.
    .refine(
      (v) => !AMOUNT_FORMAT.test(v) || (BigInt(v) >= MIN_TOPUP_MINOR && BigInt(v) <= MAX_TOPUP_MINOR),
      'Amount must be between INR 1 and INR 1,00,000',
    ),
});
export type CreateTopUpInput = z.infer<typeof createTopUpSchema>;

export const paymentIntentParams = z.object({ paymentIntentId: z.string().uuid() });