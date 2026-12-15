import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1),
  DATABASE_URL_TEST: z.string().optional(),
  JWT_ACCESS_SECRET: z.string().min(32),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const missing = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
  throw new Error(`Invalid environment configuration: ${missing}`);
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
};