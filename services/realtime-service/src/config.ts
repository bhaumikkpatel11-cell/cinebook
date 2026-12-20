import { loadConfig } from '@cinebook/config';
import { z } from 'zod';

const RealtimeConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4007),
  INSTANCE_ID: z.string().min(1).default('realtime-1'),
  REDIS_URL: z.string().url(),
  AUTH_JWKS_URL: z.string().url().default('http://localhost:4001/.well-known/jwks.json'),
  JWT_ISSUER: z.string().min(1).default('cinebook-auth'),
  JWT_AUDIENCE: z.string().min(1).default('cinebook-api'),
  WEB_ORIGINS: z
    .string()
    .default('http://localhost:5173,http://localhost:3000')
    .transform((raw) =>
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  MAX_CONNECTIONS: z.coerce.number().int().positive().default(2000),
  EVENTS_PER_SEC: z.coerce.number().int().positive().default(20),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type RealtimeConfig = z.infer<typeof RealtimeConfigSchema>;

export function loadRealtimeConfig(env: NodeJS.ProcessEnv = process.env): RealtimeConfig {
  return loadConfig(RealtimeConfigSchema, env);
}
