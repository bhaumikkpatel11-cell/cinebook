import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool, runMigrations } from '@cinebook/db';
import { startServer } from '@cinebook/http';
import { createLogger } from '@cinebook/logger';
import { createRedis } from '@cinebook/redis';
import { createAuthApp } from './app.js';
import { loadAuthConfig } from './config.js';
import { createJwtSigner } from './lib/jwt.js';
import { createAuthService } from './services/auth.service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '../migrations');

async function main() {
  const config = loadAuthConfig();
  const logger = createLogger({ service: 'auth-service', level: config.LOG_LEVEL });

  await runMigrations({ databaseUrl: config.DATABASE_URL, dir: migrationsDir });
  logger.info('Database migrations applied');

  const pool = createPool({
    connectionString: config.DATABASE_URL,
    max: 10,
    applicationName: 'auth-service',
  });
  const redis = createRedis(config.REDIS_URL, { name: 'auth-service', logger });

  const jwtSigner = await createJwtSigner({
    privateKeyBase64: config.JWT_PRIVATE_KEY,
    publicKeyBase64: config.JWT_PUBLIC_KEY,
    keyId: config.JWT_KEY_ID,
    issuer: config.JWT_ISSUER,
    audience: config.JWT_AUDIENCE,
    accessTokenTtlSec: config.ACCESS_TOKEN_TTL_SEC,
  });

  const authService = await createAuthService({
    pool,
    jwtSigner,
    refreshTokenTtlDays: config.REFRESH_TOKEN_TTL_DAYS,
  });

  await authService.seedUsers({
    adminEmail: config.ADMIN_EMAIL,
    adminPassword: config.ADMIN_PASSWORD,
    demoEmail: config.DEMO_EMAIL,
    demoPassword: config.DEMO_PASSWORD,
  });
  logger.info('Default admin and demo accounts ensured');

  const app = createAuthApp({
    logger,
    pool,
    redis,
    authService,
    internalToken: config.INTERNAL_TOKEN,
    cookieSecure: config.COOKIE_SECURE,
    refreshTokenTtlDays: config.REFRESH_TOKEN_TTL_DAYS,
  });

  await startServer(app, {
    port: config.PORT,
    logger,
    onShutdown: [
      async () => {
        await redis.quit();
      },
      async () => {
        await pool.end();
      },
    ],
  });
}

main().catch((err) => {
  console.error('Failed to start auth-service:', err);
  process.exit(1);
});
