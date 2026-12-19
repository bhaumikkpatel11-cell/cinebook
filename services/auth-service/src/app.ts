import { checkDb, type Pool } from '@cinebook/db';
import { createApp } from '@cinebook/http';
import type { Logger } from '@cinebook/logger';
import { checkRedis, type RedisClient } from '@cinebook/redis';
import type { Express } from 'express';
import { registerAuthRoutes } from './routes/auth.routes.js';
import type { AuthService } from './services/auth.service.js';

export interface CreateAuthAppOptions {
  logger: Logger;
  pool: Pool;
  redis: RedisClient;
  authService: AuthService;
  internalToken: string;
  cookieSecure: boolean;
  refreshTokenTtlDays: number;
}

export function createAuthApp(options: CreateAuthAppOptions): Express {
  const { logger, pool, redis, authService, internalToken, cookieSecure, refreshTokenTtlDays } =
    options;

  return createApp({
    service: 'auth-service',
    logger,
    readiness: async () => {
      const [db, cache] = await Promise.all([checkDb(pool), checkRedis(redis)]);
      return { db, redis: cache };
    },
    routes(app) {
      registerAuthRoutes(app, {
        authService,
        internalToken,
        cookieSecure,
        refreshTokenTtlDays,
      });
    },
  });
}
