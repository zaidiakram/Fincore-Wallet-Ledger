import { z } from 'zod';

export const DISPUTE_STATUSES = ['open', 'resolved', 'rejected'] as const;

export const openDisputeSchema = z.object({
  walletId: z.string().uuid(),
  transactionId: z.string().uuid(),
  reason: z.string().trim().min(10, 'Please describe the problem in at least 10 characters').max(1000),
});
export type OpenDisputeInput = z.infer<typeof openDisputeSchema>;

export const resolveDisputeSchema = z.object({
  outcome: z.enum(['resolved', 'rejected']),
  note: z.string().trim().min(3).max(1000),
});
export type ResolveDisputeInput = z.infer<typeof resolveDisputeSchema>;

export const disputeParams = z.object({ disputeId: z.string().uuid() });

export const listDisputesQuery = z.object({
  status: z.enum(DISPUTE_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().uuid().optional(),
});
export type ListDisputesQuery = z.infer<typeof listDisputesQuery>;