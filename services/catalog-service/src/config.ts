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
  .default('true')
  .transform((value) => value === 'true');

export const catalogConfigSchema = z.object({
  NODE_ENV: nodeEnv,
  LOG_LEVEL: logLevel,
  PORT: port.default(4002),
  DATABASE_URL: postgresUrl,
  REDIS_URL: redisUrl,
  INTERNAL_TOKEN: secret(16),
  TMDB_READ_TOKEN: z.string().default(''),
  TMDB_REGION: z.string().trim().min(2).max(4).default('IN'),
  TMDB_IMAGE_BASE: z.string().url().default('https://image.tmdb.org/t/p'),
  SYNC_ON_START: booleanString,
  SHOW_DAYS_AHEAD: z.coerce.number().int().min(1).max(30).default(7),
  CACHE_TTL_SEC: z.coerce.number().int().min(1).max(3600).default(300),
});

export type CatalogConfig = Readonly<z.infer<typeof catalogConfigSchema>>;

export function loadCatalogConfig(env: NodeJS.ProcessEnv = process.env): CatalogConfig {
  return loadConfig(catalogConfigSchema, env);
}
