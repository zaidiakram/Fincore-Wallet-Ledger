import { z } from 'zod';
import { AppError } from '../../http';

/** Per-transfer limit: INR 1 crore = 1,000,000,000 paise. */
export const MAX_TRANSFER_MINOR = 1_000_000_000n;

const AMOUNT_FORMAT = /^[1-9]\d{0,15}$/;

export const createTransferSchema = z.object({
  fromWalletId: z.string().uuid(),
  beneficiaryId: z.string().uuid(),
  // Amount in paise as a string, e.g. "5000" = INR 50.00 (no decimals, no floats)
  amount: z
    .string()
    .regex(AMOUNT_FORMAT, 'Amount must be a positive whole number of paise, e.g. "5000"')
    // Zod 4 runs every check even if an earlier one failed, so this check must
    // never call BigInt() on invalid text (that would crash with a 500).
    .refine((v) => !AMOUNT_FORMAT.test(v) || BigInt(v) <= MAX_TRANSFER_MINOR, 'Amount exceeds the per-transfer limit'),
  description: z.string().trim().max(140).optional(),
});
export type CreateTransferInput = z.infer<typeof createTransferSchema>;

export const transferParams = z.object({ transferId: z.string().uuid() });

export const reverseSchema = z.object({
  reason: z.string().trim().min(3).max(200),
});

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,255}$/;

export function parseIdempotencyKey(value: string | undefined): string {
  if (!value || !IDEMPOTENCY_KEY.test(value)) {
    throw new AppError(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'Send an Idempotency-Key header (8-255 letters, digits, "-" or "_")',
    );
  }
  return value;
}