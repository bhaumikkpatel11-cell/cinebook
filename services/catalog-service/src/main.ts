import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool, runMigrations } from '@cinebook/db';
import { startServer } from '@cinebook/http';
import { createLogger } from '@cinebook/logger';
import { createRedis } from '@cinebook/redis';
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

  const runSyncAndShows = async () => {
    if (config.TMDB_READ_TOKEN.trim()) {
      await syncTmdbMovies({
        pool,
        cache,
        logger,
        token: config.TMDB_READ_TOKEN.trim(),
        region: config.TMDB_REGION,
      });
    } else {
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

  const app = createCatalogApp({
    logger,
    pool,
    redis,
    catalogService,
    internalToken: config.INTERNAL_TOKEN,
  });

  await startServer(app, {
    port: config.PORT,
    logger,
    onShutdown: [
      async () => {
        clearInterval(dailyTimer);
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
