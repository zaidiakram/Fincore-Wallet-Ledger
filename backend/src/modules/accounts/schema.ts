import { z } from 'zod';

const uuid = z.string().uuid();

export const customerParams = z.object({ customerId: uuid });
export const walletParams = z.object({ walletId: uuid });
export const beneficiaryParams = z.object({ customerId: uuid, beneficiaryId: uuid });

// Only INR is supported: the system ledger accounts are INR.
export const createWalletSchema = z.object({
  currency: z.enum(['INR']).default('INR'),
});

export const addBeneficiarySchema = z.object({
  accountNumber: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^FC\d{10}$/, 'Account number must look like FC0123456789'),
  nickname: z.string().trim().min(1).max(80),
});

export const TRANSACTION_TYPES = [
  'deposit', 'withdrawal', 'transfer', 'fee', 'refund', 'reversal', 'settlement', 'adjustment',
] as const;

export const historyQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  before: z.coerce.number().int().positive().optional(), // cursor: entries older than this id
  type: z.enum(TRANSACTION_TYPES).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});
export type HistoryQuery = z.infer<typeof historyQuery>;