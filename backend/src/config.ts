import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1),
  DATABASE_URL_TEST: z.string().optional(),
  JWT_ACCESS_SECRET: z.string().min(32),
  REDIS_URL: z.string().min(1).optional(),
  RAZORPAY_KEY_ID: z.string().startsWith('rzp_test_', 'Only Razorpay TEST keys (rzp_test_...) are allowed').optional(),
  RAZORPAY_KEY_SECRET: z.string().min(10).optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().min(16).optional(),
  // Email: Ethereal sandbox only (messages never reach real inboxes)
  SMTP_HOST: z.literal('smtp.ethereal.email', 'Only the Ethereal email sandbox is allowed').optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  EMAIL_FROM: z.string().default('FinCore <no-reply@fincore.test>'),
  // Public simulated demo only: show the MFA code on screen even when NODE_ENV=production
  DEMO_SHOW_MFA_CODE: z.enum(['true', 'false']).default('false'),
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
  demoShowMfaCode: env.DEMO_SHOW_MFA_CODE === 'true',
  port: env.API_PORT,
  databaseUrl: isTest ? (env.DATABASE_URL_TEST ?? '') : env.DATABASE_URL,
  jwtAccessSecret: env.JWT_ACCESS_SECRET,
  redisUrl: env.REDIS_URL,
  razorpay: {
    keyId: env.RAZORPAY_KEY_ID,
    keySecret: env.RAZORPAY_KEY_SECRET,
    webhookSecret: env.RAZORPAY_WEBHOOK_SECRET,
  },
  smtp: {
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    user: env.SMTP_USER,
    pass: env.SMTP_PASS,
    from: env.EMAIL_FROM,
  },
};