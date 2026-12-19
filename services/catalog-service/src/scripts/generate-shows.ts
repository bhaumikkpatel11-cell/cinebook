import { createPool } from '@cinebook/db';
import { createLogger } from '@cinebook/logger';
import { createRedis } from '@cinebook/redis';
import { createCatalogCache } from '../cache/index.js';
import { loadCatalogConfig } from '../config.js';
import { generateShows } from '../shows/generator.js';

const config = loadCatalogConfig();
const logger = createLogger({ service: 'catalog-gen-shows', level: config.LOG_LEVEL });
const pool = createPool({ connectionString: config.DATABASE_URL, applicationName: 'catalog-gen' });
const redis = createRedis(config.REDIS_URL, { name: 'catalog-gen', logger });
const cache = createCatalogCache({ redis, logger, ttlSec: config.CACHE_TTL_SEC });

try {
  const result = await generateShows({
    pool,
    cache,
    logger,
    daysAhead: config.SHOW_DAYS_AHEAD,
  });
  console.log('Show generation result:', result);
} finally {
  await redis.quit();
  await pool.end();
}
