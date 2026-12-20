import { loadConfig } from '@cinebook/config';
import { z } from 'zod';

const urlOrCommaUrls = z
  .string()
  .min(1)
  .refine(
    (raw) =>
      raw
        .split(',')
        .map((u) => u.trim())
        .filter(Boolean)
        .every((u) => z.string().url().safeParse(u).success),
    'Must be a valid URL or comma-separated list of URLs',
  );

const PaymentConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4004),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  INTERNAL_TOKEN: z.string().min(16),
  WEBHOOK_SECRET: z.string().min(16),
  BOOKING_URL: urlOrCommaUrls.default('http://localhost:4003'),
  PROVIDER_URL: z.string().url().default('http://localhost:4005'),
  SELF_WEBHOOK_URL: z.string().url().default('http://localhost:4004/webhooks/provider'),
  EVENTS_ENABLED: z
    .string()
    .optional()
    .transform((v) => v !== 'false'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type PaymentConfig = z.infer<typeof PaymentConfigSchema>;

export function loadPaymentConfig(env: NodeJS.ProcessEnv = process.env): PaymentConfig {
  return loadConfig(PaymentConfigSchema, env);
}
