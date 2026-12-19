import { checkDb, type Pool } from '@cinebook/db';
import { createApp } from '@cinebook/http';
import type { Logger } from '@cinebook/logger';
import { checkRedis, type RedisClient } from '@cinebook/redis';
import type { Express } from 'express';
import { registerCatalogRoutes } from './routes/catalog.routes.js';
import type { CatalogService } from './services/catalog.service.js';

export function createCatalogApp(options: {
  logger: Logger;
  pool: Pool;
  redis: RedisClient;
  catalogService: CatalogService;
  internalToken: string;
}): Express {
  const { logger, pool, redis, catalogService, internalToken } = options;

  return createApp({
    service: 'catalog-service',
    logger,
    readiness: async () => {
      const [db, cache] = await Promise.all([checkDb(pool), checkRedis(redis)]);
      return { db, redis: cache };
    },
    routes(app) {
      registerCatalogRoutes(app, { catalogService, internalToken });
    },
  });
}
