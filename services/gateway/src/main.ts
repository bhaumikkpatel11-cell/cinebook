import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '@cinebook/http';
import { createLogger } from '@cinebook/logger';
import { createRedis } from '@cinebook/redis';
import { createGatewayApp } from './app.js';
import { loadGatewayConfig } from './config.js';
import { createJwtVerifier } from './middleware/jwt.js';
import { createRedisRateLimiter } from './middleware/rate-limit.js';
import { loadRoutesFromDir } from './routes/registry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const routesDir = path.resolve(__dirname, './routes.d');

async function main() {
  const config = loadGatewayConfig();
  const logger = createLogger({ service: 'gateway', level: config.LOG_LEVEL });

  const routes = await loadRoutesFromDir(routesDir, process.env);
  logger.info({ routeCount: routes.length }, 'Loaded gateway route registry');

  const redis = createRedis(config.REDIS_URL, { name: 'gateway', logger });
  const jwtVerifier = createJwtVerifier({
    jwksUrl: config.AUTH_JWKS_URL,
    issuer: config.JWT_ISSUER,
    audience: config.JWT_AUDIENCE,
  });
  const rateLimiter = createRedisRateLimiter(redis, logger);

  const app = createGatewayApp({
    logger,
    redis,
    routes,
    internalToken: config.INTERNAL_TOKEN,
    jwtVerifier,
    rateLimiter,
    webOrigins: config.WEB_ORIGINS,
    trustProxy: config.TRUST_PROXY,
  });

  await startServer(app, {
    port: config.PORT,
    logger,
    onShutdown: [
      async () => {
        await redis.quit();
      },
    ],
  });
}

main().catch((err) => {
  console.error('Failed to start gateway:', err);
  process.exit(1);
});
