import { hostname } from 'node:os';
import { STREAM_PAYMENT } from '@cinebook/contracts/events';
import { checkDb, createPool } from '@cinebook/db';
import { createOutboxRelay } from '@cinebook/events';
import { createApp, startServer } from '@cinebook/http';
import { createLogger } from '@cinebook/logger';
import { checkRedis, createRedis } from '@cinebook/redis';
import { createPaymentApp } from './app.js';
import { loadPaymentConfig } from './config.js';
import { runPaymentMigrations } from './db/migrate.js';
import { startPaymentEvents } from './events/index.js';
import { createProviderClient } from './provider/client.js';
import { createPaymentService } from './services/payment.service.js';
import { createReconcileWorker } from './workers/reconcile.js';

const config = loadPaymentConfig();
const rawRole = (process.env.ROLE ?? 'all').toLowerCase();
const role: 'api' | 'worker' | 'all' = rawRole === 'api' || rawRole === 'worker' ? rawRole : 'all';

const logger = createLogger({
  service: role === 'worker' ? 'payment-worker' : 'payment-service',
  level: config.LOG_LEVEL,
});

await runPaymentMigrations(config.DATABASE_URL);

const pool = createPool({
  connectionString: config.DATABASE_URL,
  max: 10,
  applicationName: role === 'worker' ? 'payment-worker' : 'payment-service',
});

const redis = createRedis(config.REDIS_URL, {
  name: role === 'worker' ? 'payment-worker' : 'payment-service',
  logger,
  enableOfflineQueue: true,
});

const providerClient = createProviderClient({
  providerUrl: config.PROVIDER_URL,
});

const paymentService = createPaymentService({
  pool,
  providerClient,
  bookingUrl: config.BOOKING_URL,
  internalToken: config.INTERNAL_TOKEN,
  selfWebhookUrl: config.SELF_WEBHOOK_URL,
});

const runApi = role === 'api' || role === 'all';
const runWorker = role === 'worker' || role === 'all';

let stopEvents: (() => Promise<void>) | null = null;
let workerRelay: ReturnType<typeof createOutboxRelay> | null = null;
let reconcileWorker: ReturnType<typeof createReconcileWorker> | null = null;

if (runApi && config.EVENTS_ENABLED) {
  const ev = await startPaymentEvents({
    pool,
    redis,
    logger,
    paymentService,
    consumerName: `payment-${hostname()}`,
  });
  stopEvents = ev.stop;
}

if (runWorker) {
  reconcileWorker = createReconcileWorker({
    pool,
    redis,
    paymentService,
    providerUrl: config.PROVIDER_URL,
    bookingUrl: config.BOOKING_URL,
    internalToken: config.INTERNAL_TOKEN,
    logger,
    workerId: process.env.INSTANCE_ID || `payment-worker-${hostname()}`,
  });
  reconcileWorker.start();

  // Worker-only processes also run a SKIP LOCKED outbox relay so reconciled events publish promptly.
  if (role === 'worker' && config.EVENTS_ENABLED) {
    workerRelay = createOutboxRelay({
      pool,
      redis,
      stream: STREAM_PAYMENT,
      logger,
    });
    workerRelay.start();
  }
}

const app = runApi
  ? createPaymentApp({
      logger,
      pool,
      redis,
      internalToken: config.INTERNAL_TOKEN,
      webhookSecret: config.WEBHOOK_SECRET,
      paymentService,
    })
  : createApp({
      service: 'payment-worker',
      logger,
      readiness: async () => {
        const [db, cache] = await Promise.all([checkDb(pool), checkRedis(redis)]);
        return { db, redis: cache };
      },
      routes() {},
    });

logger.info({ role, port: config.PORT }, 'Starting payment process');

await startServer(app, {
  port: config.PORT,
  logger,
  onShutdown: [
    async () => {
      if (reconcileWorker) await reconcileWorker.stop();
    },
    async () => {
      if (workerRelay) await workerRelay.stop();
    },
    async () => {
      if (stopEvents) await stopEvents();
    },
    async () => {
      await redis.quit();
    },
    async () => {
      await pool.end();
    },
  ],
});
