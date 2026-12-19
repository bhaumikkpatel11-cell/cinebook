import { createPool } from '@cinebook/db';
import { createLogger } from '@cinebook/logger';
import { createRedis } from '@cinebook/redis';
import { createCatalogCache } from '../cache/index.js';
import { loadCatalogConfig } from '../config.js';
import { syncTmdbMovies } from '../tmdb/sync.js';

const config = loadCatalogConfig();
if (!config.TMDB_READ_TOKEN.trim()) {
  console.error('TMDB_READ_TOKEN is empty; nothing to sync.');
  process.exit(1);
}

const logger = createLogger({ service: 'catalog-sync-tmdb', level: config.LOG_LEVEL });
const pool = createPool({ connectionString: config.DATABASE_URL, applicationName: 'catalog-sync' });
const redis = createRedis(config.REDIS_URL, { name: 'catalog-sync', logger });
const cache = createCatalogCache({ redis, logger, ttlSec: config.CACHE_TTL_SEC });

try {
  const result = await syncTmdbMovies({
    pool,
    cache,
    logger,
    token: config.TMDB_READ_TOKEN.trim(),
    region: config.TMDB_REGION,
  });
  console.log('TMDB sync result:', {
    skipped: result.skipped,
    upserted: result.upserted,
    archived: result.archived,
    sampleTitles: result.titles.slice(0, 3),
  });
} finally {
  await redis.quit();
  await pool.end();
}
