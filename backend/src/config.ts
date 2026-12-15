import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1),
  DATABASE_URL_TEST: z.string().optional(),
  JWT_ACCESS_SECRET: z.string().min(32),
  // Payments: TEST keys only. A live key stops the server from starting.
  RAZORPAY_KEY_ID: z.string().startsWith('rzp_test_', 'Only Razorpay TEST keys (rzp_test_...) are allowed').optional(),
  RAZORPAY_KEY_SECRET: z.string().min(10).optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().min(16).optional(),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
  throw new Error(`Invalid environment configuration: ${problems}`);
}

const env = parsed.data;
const isTest = Boolean(process.env.VITEST);

export const config = {
  env: env.NODE_ENV,
  isTest,
  port: env.API_PORT,
  // Tests always use the separate *_test database
  databaseUrl: isTest ? (env.DATABASE_URL_TEST ?? '') : env.DATABASE_URL,
  jwtAccessSecret: env.JWT_ACCESS_SECRET,
  razorpay: {
    keyId: env.RAZORPAY_KEY_ID,
    keySecret: env.RAZORPAY_KEY_SECRET,
    webhookSecret: env.RAZORPAY_WEBHOOK_SECRET,
  },
};