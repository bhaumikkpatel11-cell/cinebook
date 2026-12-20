import { STREAM_BOOKING } from '@cinebook/contracts/events';
import { checkDb, createPool } from '@cinebook/db';
import { createOutboxRelay } from '@cinebook/events';
import { createApp, startServer } from '@cinebook/http';
import { createLogger } from '@cinebook/logger';
import { checkRedis, createRedis } from '@cinebook/redis';
import { createBookingApp } from './app.js';
import { createCatalogClient } from './catalog/client.js';
import { loadBookingConfig } from './config.js';
import { runBookingMigrations } from './db/migrate.js';
import { startBookingEvents } from './events/index.js';
import { createSeatLockManager } from './locks/seat-locks.js';
import { createBookingMetrics } from './metrics/index.js';
import { createBookingService } from './services/booking.service.js';
import { startIdempotencyCleanup } from './services/cleanup.js';
import { createBookingTransitions } from './services/transitions.js';
import { createExpiryWorker } from './workers/expiry.js';
import { demoRequestContext } from './demo/context.js';

const config = loadBookingConfig();
const rawRole = (process.env.ROLE ?? 'all').toLowerCase();
const role: 'api' | 'worker' | 'all' = rawRole === 'api' || rawRole === 'worker' ? rawRole : 'all';

const logger = createLogger({
  service: role === 'worker' ? 'booking-worker' : 'booking-service',
  level: config.LOG_LEVEL,
});

await runBookingMigrations(config.DATABASE_URL);

const pool = createPool({
  connectionString: config.DATABASE_URL,
  max: config.PG_POOL_MAX,
  applicationName: config.INSTANCE_ID,
});

const redis = createRedis(config.REDIS_URL, {
  name: config.INSTANCE_ID,
  logger,
  enableOfflineQueue: role === 'worker',
  commandTimeout: Math.max(config.REDIS_LOCK_TIMEOUT_MS, role === 'worker' ? 2000 : 250),
  maxRetriesPerRequest: role === 'worker' ? 3 : 1,
});

const seatLocks = createSeatLockManager({
  redis,
  logger,
  timeoutMs: config.REDIS_LOCK_TIMEOUT_MS,
});

const runApi = role === 'api' || role === 'all';
const runWorker = role === 'worker' || role === 'all';
const eventsEnabled = process.env.EVENTS_ENABLED !== 'false';

let stopCleanup: (() => void) | null = null;
let eventsRedis: ReturnType<typeof createRedis> | null = null;
let events: Awaited<ReturnType<typeof startBookingEvents>> | null = null;
let workerRelay: ReturnType<typeof createOutboxRelay> | null = null;
let expiryWorker: ReturnType<typeof createExpiryWorker> | null = null;

if (runWorker) {
  expiryWorker = createExpiryWorker({
    pool,
    redis,
    seatLocks,
    logger,
    workerId: config.INSTANCE_ID,
  });
  expiryWorker.start();

  // Worker-only processes also run a SKIP LOCKED outbox relay so expired events publish even under API load.
  if (role === 'worker' && eventsEnabled) {
    eventsRedis = createRedis(config.REDIS_URL, {
      name: `${config.INSTANCE_ID}-relay`,
      logger,
      enableOfflineQueue: true,
    });
    workerRelay = createOutboxRelay({
      pool,
      redis: eventsRedis,
      stream: STREAM_BOOKING,
      logger,
    });
    workerRelay.start();
  }
}

let app;
if (runApi) {
  const rawMetrics = createBookingMetrics(redis);
  const metrics = {
    inc(name: Parameters<typeof rawMetrics.inc>[0]) {
      if (demoRequestContext.getStore()?.isDemo) return;
      rawMetrics.inc(name);
    },
    incConflictBucket(nowMs?: number) {
      if (demoRequestContext.getStore()?.isDemo) return;
      rawMetrics.incConflictBucket(nowMs);
    },
    read: rawMetrics.read.bind(rawMetrics),
  };

  const demoAwareSeatLocks = {
    checkTaken: (showId: string, seats: string[]) => {
      if (demoRequestContext.getStore()?.skipRedisLock) {
        return Promise.resolve({ status: 'bypassed' as const });
      }
      return seatLocks.checkTaken(showId, seats);
    },
    acquire: (showId: string, seats: string[], bookingId: string, ttlMs: number) => {
      if (demoRequestContext.getStore()?.skipRedisLock) {
        return Promise.resolve({ status: 'bypassed' as const });
      }
      return seatLocks.acquire(showId, seats, bookingId, ttlMs);
    },
    release: (showId: string, seats: string[], bookingId: string) => {
      if (demoRequestContext.getStore()?.skipRedisLock) {
        return Promise.resolve(0);
      }
      return seatLocks.release(showId, seats, bookingId);
    },
  };

  // Suppress outbox inserts for synthetic demo show requests so Redis Streams stay clean.
  // Never wrap callback-style pool.connect(cb) used internally by pg-pool's pool.query().
  const demoAwarePool = new Proxy(pool, {
    get(target, prop) {
      if (prop === 'connect') {
        return (...args: unknown[]) => {
          if (typeof args[0] === 'function') {
            return (target.connect as (...a: unknown[]) => unknown)(...args);
          }
          return target.connect().then((client) => {
            if (!demoRequestContext.getStore()?.isDemo) return client;
            const origQuery = client.query.bind(client);
            const origRelease = client.release.bind(client);
            client.query = ((...qArgs: unknown[]) => {
              const text = typeof qArgs[0] === 'string' ? qArgs[0] : '';
              if (text.includes('INSERT INTO outbox')) {
                return Promise.resolve({ rowCount: 1, rows: [] });
              }
              return (origQuery as (...a: unknown[]) => unknown)(...qArgs);
            }) as typeof client.query;
            client.release = ((err?: Error | boolean) => {
              client.query = origQuery;
              client.release = origRelease;
              return origRelease(err);
            }) as typeof client.release;
            return client;
          });
        };
      }
      const val = Reflect.get(target, prop, target) as unknown;
      return typeof val === 'function' ? (val as (...a: unknown[]) => unknown).bind(target) : val;
    },
  });

  const catalogClient = createCatalogClient({
    catalogUrl: config.CATALOG_URL,
    internalToken: config.INTERNAL_TOKEN,
    redis,
    logger,
    redisTimeoutMs: config.REDIS_LOCK_TIMEOUT_MS,
  });

  const bookingService = createBookingService({
    pool: demoAwarePool,
    redis,
    catalogClient,
    seatLocks: demoAwareSeatLocks,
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

  stopCleanup = startIdempotencyCleanup({ pool, redis, logger });

  if (eventsEnabled) {
    eventsRedis = createRedis(config.REDIS_URL, {
      name: `${config.INSTANCE_ID}-events`,
      logger,
      enableOfflineQueue: true,
    });
    events = await startBookingEvents({
      pool,
      redis: eventsRedis,
      logger,
      transitions,
      consumerName: config.INSTANCE_ID,
    });
  }

  app = createBookingApp({
    logger,
    pool,
    redis,
    instanceId: config.INSTANCE_ID,
    internalToken: config.INTERNAL_TOKEN,
    bookingService,
    transitions,
    metrics,
    seatLocks: demoAwareSeatLocks,
    demoTargetUrls: (process.env.DEMO_TARGET_URLS || `http://127.0.0.1:${config.PORT}`)
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean),
  });
} else {
  app = createApp({
    service: 'booking-worker',
    logger,
    readiness: async () => {
      const [db, cache] = await Promise.all([checkDb(pool), checkRedis(redis)]);
      return { db, redis: cache };
    },
    routes() {},
  });
}

logger.info(
  { role, instanceId: config.INSTANCE_ID, port: config.PORT },
  'Starting booking process',
);

await startServer(app, {
  port: config.PORT,
  logger,
  onShutdown: [
    async () => {
      if (expiryWorker) await expiryWorker.stop();
    },
    async () => {
      if (workerRelay) await workerRelay.stop();
    },
    async () => {
      if (events) await events.stop();
    },
    async () => {
      if (eventsRedis) await eventsRedis.quit();
    },
    async () => {
      if (stopCleanup) stopCleanup();
    },
    async () => {
      await redis.quit();
    },
    async () => {
      await pool.end();
    },
  ],
});
