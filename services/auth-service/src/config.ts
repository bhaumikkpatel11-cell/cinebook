import {
  loadConfig,
  logLevel,
  nodeEnv,
  port,
  postgresUrl,
  redisUrl,
  secret,
} from '@cinebook/config';
import { z } from 'zod';

const booleanString = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

export const authConfigSchema = z.object({
  NODE_ENV: nodeEnv,
  LOG_LEVEL: logLevel,
  PORT: port.default(4001),
  DATABASE_URL: postgresUrl,
  REDIS_URL: redisUrl,
  INTERNAL_TOKEN: secret(16),
  JWT_PRIVATE_KEY: z.string().min(1),
  JWT_PUBLIC_KEY: z.string().min(1),
  JWT_KEY_ID: z.string().min(1),
  JWT_ISSUER: z.string().min(1).default('cinebook-auth'),
  JWT_AUDIENCE: z.string().min(1).default('cinebook'),
  ACCESS_TOKEN_TTL_SEC: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),
  COOKIE_SECURE: booleanString,
  ADMIN_EMAIL: z.string().email(),
  ADMIN_PASSWORD: secret(8),
  DEMO_EMAIL: z.string().email().default('demo@cinebook.dev'),
  DEMO_PASSWORD: secret(8),
});

export type AuthConfig = Readonly<z.infer<typeof authConfigSchema>>;

export function loadAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  return loadConfig(authConfigSchema, env);
}
