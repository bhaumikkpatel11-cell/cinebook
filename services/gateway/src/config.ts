import { loadConfig, logLevel, nodeEnv, port, redisUrl, secret } from '@cinebook/config';
import { z } from 'zod';

export const gatewayConfigSchema = z.object({
  NODE_ENV: nodeEnv,
  LOG_LEVEL: logLevel,
  PORT: port.default(8080),
  REDIS_URL: redisUrl,
  INTERNAL_TOKEN: secret(16),
  AUTH_JWKS_URL: z.string().url(),
  JWT_ISSUER: z.string().min(1).default('cinebook-auth'),
  JWT_AUDIENCE: z.string().min(1).default('cinebook'),
  WEB_ORIGINS: z
    .string()
    .default('http://localhost:5173')
    .transform((raw) =>
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  TRUST_PROXY: z.coerce.number().int().min(0).default(1),
});

export type GatewayConfig = Readonly<z.infer<typeof gatewayConfigSchema>>;

export function loadGatewayConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  return loadConfig(gatewayConfigSchema, env);
}
