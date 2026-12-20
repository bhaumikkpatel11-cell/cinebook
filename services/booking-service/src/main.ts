import { createPool } from '@cinebook/db';
import { startServer } from '@cinebook/http';
import { createLogger } from '@cinebook/logger';
import { createRedis } from '@cinebook/redis';
import { createBookingApp } from './app.js';
import { createCatalogClient } from './catalog/client.js';
import { loadBookingConfig } from './config.js';
import { runBookingMigrations } from './db/migrate.js';
import { createSeatLockManager } from './locks/seat-locks.js';
import { createBookingMetrics } from './metrics/index.js';
import { startBookingEvents } from './events/index.js';
import { createBookingService } from './services/booking.service.js';
import { startIdempotencyCleanup } from './services/cleanup.js';
import { createBookingTransitions } from './services/transitions.js';

const config = loadBookingConfig();
const logger = createLogger({ service: 'booking-service', level: config.LOG_LEVEL });

await runBookingMigrations(config.DATABASE_URL);

const pool = createPool({
  connectionString: config.DATABASE_URL,
  max: config.PG_POOL_MAX,
  applicationName: config.INSTANCE_ID,
});

const redis = createRedis(config.REDIS_URL, {
  name: config.INSTANCE_ID,
  logger,
  enableOfflineQueue: false,
  commandTimeout: Math.max(config.REDIS_LOCK_TIMEOUT_MS, 250),
  maxRetriesPerRequest: 1,
});

const seatLocks = createSeatLockManager({
  redis,
  logger,
  timeoutMs: config.REDIS_LOCK_TIMEOUT_MS,
});
const metrics = createBookingMetrics(redis);
const catalogClient = createCatalogClient({
  catalogUrl: config.CATALOG_URL,
  internalToken: config.INTERNAL_TOKEN,
  redis,
  logger,
  redisTimeoutMs: config.REDIS_LOCK_TIMEOUT_MS,
});

const bookingService = createBookingService({
  pool,
  redis,
  catalogClient,
  seatLocks,
  metrics,
  holdTtlSec: config.HOLD_TTL_SEC,
  maxSeatsPerBooking: config.MAX_SEATS_PER_BOOKING,
  bookingCutoffMin: config.BOOKING_CUTOFF_MIN,
});

const transitions = createBookingTransitions({
  pool,
  seatLocks,
  cancelWindowMin: config.CANCEL_WINDOW_MIN,
});

const stopCleanup = startIdempotencyCleanup({ pool, redis, logger });

// Dedicated Redis connection for streams so offline queue / blocking reads do not collide with fast-fail locks.
const eventsEnabled = process.env.EVENTS_ENABLED !== 'false';
const eventsRedis = eventsEnabled
  ? createRedis(config.REDIS_URL, {
      name: `${config.INSTANCE_ID}-events`,
      logger,
      enableOfflineQueue: true,
    })
  : null;
const events = eventsRedis
  ? await startBookingEvents({
      pool,
      redis: eventsRedis,
      logger,
      transitions,
      consumerName: config.INSTANCE_ID,
    })
  : null;

const app = createBookingApp({
  logger,
  pool,
  redis,
  instanceId: config.INSTANCE_ID,
  internalToken: config.INTERNAL_TOKEN,
  bookingService,
  transitions,
  metrics,
});

await startServer(app, {
  port: config.PORT,
  logger,
  onShutdown: [
    async () => {
      if (events) await events.stop();
    },
    async () => {
      if (eventsRedis) await eventsRedis.quit();
    },
    async () => {
      stopCleanup();
    },
    async () => {
      await redis.quit();
    },
    async () => {
      await pool.end();
    },
  ],
});
