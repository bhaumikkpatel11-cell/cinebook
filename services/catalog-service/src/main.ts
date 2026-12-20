import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDb, createPool, runMigrations } from '@cinebook/db';
import { startServer } from '@cinebook/http';
import { createLogger } from '@cinebook/logger';
import { checkRedis, createRedis } from '@cinebook/redis';
import express from 'express';
import { createCatalogApp } from './app.js';
import { createCatalogCache } from './cache/index.js';
import { loadCatalogConfig } from './config.js';
import { createCatalogRepository } from './repositories/catalog.repository.js';
import { seedCatalogInfra, seedFallbackMovies } from './seed/seed.js';
import { createCatalogService } from './services/catalog.service.js';
import { generateShows } from './shows/generator.js';
import { syncTmdbMovies } from './tmdb/sync.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '../migrations');
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const RETRY_INTERVAL_MS = 30 * 60 * 1000;

type TmdbHealthStatus = 'ok' | 'failing' | 'disabled';

async function main() {
  const config = loadCatalogConfig();
  const logger = createLogger({ service: 'catalog-service', level: config.LOG_LEVEL });

  await runMigrations({ databaseUrl: config.DATABASE_URL, dir: migrationsDir });
  logger.info('Catalog database migrations applied');

  const pool = createPool({
    connectionString: config.DATABASE_URL,
    max: 10,
    applicationName: 'catalog-service',
  });
  // Fail open quickly on Redis outages so browsing never stalls.
  const redis = createRedis(config.REDIS_URL, {
    name: 'catalog-service',
    logger,
    enableOfflineQueue: false,
    commandTimeout: 250,
  });

  const cache = createCatalogCache({ redis, logger, ttlSec: config.CACHE_TTL_SEC });
  const repo = createCatalogRepository(pool, config.TMDB_IMAGE_BASE);
  const catalogService = createCatalogService({ repo, cache });

  const infraSeed = await seedCatalogInfra(pool);
  logger.info(infraSeed, 'Catalog cities, theaters, and screens ensured');

  let tmdbStatus: TmdbHealthStatus = config.TMDB_READ_TOKEN.trim() ? 'ok' : 'disabled';
  let lastSyncError: string | null = null;
  let retryTimer: NodeJS.Timeout | null = null;

  const scheduleRetry = () => {
    if (retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      runSyncAndShows().catch((err) => {
        logger.warn({ err }, 'Retry TMDB sync threw unexpectedly');
      });
    }, RETRY_INTERVAL_MS);
    retryTimer.unref();
  };

  const clearRetry = () => {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const runSyncAndShows = async () => {
    const token = config.TMDB_READ_TOKEN.trim();
    if (token) {
      try {
        await syncTmdbMovies({
          pool,
          cache,
          logger,
          token,
          region: config.TMDB_REGION,
        });
        tmdbStatus = 'ok';
        lastSyncError = null;
        clearRetry();
      } catch (err) {
        tmdbStatus = 'failing';
        lastSyncError = err instanceof Error ? err.message : String(err);
        logger.warn(
          { err, lastSyncError, retryInMin: 30 },
          'TMDB sync failed; keeping service up and scheduling retry',
        );
        const nowShowingRes = await pool.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM movies WHERE status = 'NOW_SHOWING'`,
        );
        if (Number(nowShowingRes.rows[0]?.count ?? '0') === 0) {
          const count = await seedFallbackMovies(pool);
          logger.info(
            { fallbackMovies: count },
            'No NOW_SHOWING movies present after TMDB failure; loaded fallback catalog',
          );
          await cache.invalidate('movies');
        }
        scheduleRetry();
      }
    } else {
      tmdbStatus = 'disabled';
      lastSyncError = null;
      const count = await seedFallbackMovies(pool);
      logger.info({ fallbackMovies: count }, 'TMDB_READ_TOKEN empty; fallback movies ensured');
      await cache.invalidate('movies');
    }

    await generateShows({
      pool,
      cache,
      logger,
      daysAhead: config.SHOW_DAYS_AHEAD,
    });
  };

  if (config.SYNC_ON_START) {
    await runSyncAndShows();
  }

  const dailyTimer = setInterval(() => {
    runSyncAndShows().catch((err) => {
      logger.error({ err }, 'Scheduled catalog sync / show generation failed');
    });
  }, ONE_DAY_MS);
  dailyTimer.unref();

  const innerApp = createCatalogApp({
    logger,
    pool,
    redis,
    catalogService,
    internalToken: config.INTERNAL_TOKEN,
  });

  // Expose tmdb health status in /health/ready without failing readiness.
  const app = express();
  app.disable('x-powered-by');
  app.get('/health/ready', async (_req, res) => {
    try {
      const [db, cacheStatus] = await Promise.all([checkDb(pool), checkRedis(redis)]);
      const allOk = db === 'ok' && cacheStatus === 'ok';
      res.status(allOk ? 200 : 503).json({
        status: allOk ? 'ok' : 'fail',
        service: 'catalog-service',
        checks: { db, redis: cacheStatus },
        tmdb: tmdbStatus,
        ...(lastSyncError ? { lastSyncError } : {}),
      });
    } catch (err) {
      logger.error({ err }, 'Readiness check threw an error');
      res.status(503).json({
        status: 'fail',
        service: 'catalog-service',
        checks: { readiness: 'fail' },
        tmdb: tmdbStatus,
      });
    }
  });
  app.use(innerApp);

  await startServer(app, {
    port: config.PORT,
    logger,
    onShutdown: [
      async () => {
        clearInterval(dailyTimer);
        clearRetry();
      },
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
  console.error('Failed to start catalog-service:', err);
  process.exit(1);
});
