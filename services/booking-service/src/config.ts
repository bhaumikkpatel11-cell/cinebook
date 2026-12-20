import { loadConfig } from '@cinebook/config';
import { z } from 'zod';

const BookingConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4003),
  INSTANCE_ID: z.string().trim().min(1).default('booking-local'),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  INTERNAL_TOKEN: z.string().min(16),
  CATALOG_URL: z.string().url().default('http://localhost:4002'),
  HOLD_TTL_SEC: z.coerce.number().int().min(1).max(3600).default(300),
  MAX_SEATS_PER_BOOKING: z.coerce.number().int().min(1).max(20).default(6),
  BOOKING_CUTOFF_MIN: z.coerce.number().int().min(0).max(240).default(10),
  CANCEL_WINDOW_MIN: z.coerce.number().int().min(0).max(1440).default(120),
  REDIS_LOCK_TIMEOUT_MS: z.coerce.number().int().min(20).max(5000).default(200),
  PG_POOL_MAX: z.coerce.number().int().min(2).max(100).default(15),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type BookingConfig = z.infer<typeof BookingConfigSchema>;

export function loadBookingConfig(env: NodeJS.ProcessEnv = process.env): BookingConfig {
  return loadConfig(BookingConfigSchema, env);
}
