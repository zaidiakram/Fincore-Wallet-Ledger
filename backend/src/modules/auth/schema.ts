import { z } from 'zod';

export const ROLES = [
  'customer',
  'support_agent',
  'operations_analyst',
  'finance_admin',
  'platform_admin',
] as const;
export type Role = (typeof ROLES)[number];

const email = z.string().trim().toLowerCase().email().max(254);

export const registerSchema = z.object({
  fullName: z.string().trim().min(1).max(200),
  email,
  password: z.string().min(12, 'Password must be at least 12 characters').max(128),
});

export const loginSchema = z.object({
  email,
  password: z.string().min(1).max(128),
});

export const mfaVerifySchema = z.object({
  challengeId: z.string().uuid(),
  code: z.string().regex(/^\d{6}$/, 'Code must be 6 digits'),
});

export const refreshSchema = z.object({
  refreshToken: z.string().min(20).max(200),
});

export const reauthSchema = z.object({
  password: z.string().min(1).max(128),
});