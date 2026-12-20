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

const NotificationConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4006),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  INTERNAL_TOKEN: z.string().min(16),
  AUTH_URL: z.string().url().default('http://localhost:4001'),
  CATALOG_URL: z.string().url().default('http://localhost:4002'),
  BOOKING_URL: urlOrCommaUrls.default('http://localhost:4003'),
  WEB_URL: z.string().url().default('http://localhost:3000'),
  SMTP_HOST: z.string().min(1).default('localhost'),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
  MAIL_FROM: z.string().email().default('tickets@cinebook.dev'),
  EVENTS_ENABLED: z
    .string()
    .optional()
    .transform((v) => v !== 'false'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type NotificationConfig = z.infer<typeof NotificationConfigSchema>;

export function loadNotificationConfig(env: NodeJS.ProcessEnv = process.env): NotificationConfig {
  return loadConfig(NotificationConfigSchema, env);
}
