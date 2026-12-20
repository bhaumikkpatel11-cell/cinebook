import { hostname } from 'node:os';
import { createPool } from '@cinebook/db';
import { startServer } from '@cinebook/http';
import { createLogger } from '@cinebook/logger';
import { createRedis } from '@cinebook/redis';
import { createPaymentApp } from './app.js';
import { loadPaymentConfig } from './config.js';
import { runPaymentMigrations } from './db/migrate.js';
import { startPaymentEvents } from './events/index.js';
import { createProviderClient } from './provider/client.js';
import { createPaymentService } from './services/payment.service.js';

const config = loadPaymentConfig();
const logger = createLogger({ service: 'payment-service', level: config.LOG_LEVEL });

await runPaymentMigrations(config.DATABASE_URL);

const pool = createPool({
  connectionString: config.DATABASE_URL,
  max: 10,
  applicationName: 'payment-service',
});

const redis = createRedis(config.REDIS_URL, {
  name: 'payment-service',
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

let stopEvents: (() => Promise<void>) | null = null;
if (config.EVENTS_ENABLED) {
  const ev = await startPaymentEvents({
    pool,
    redis,
    logger,
    paymentService,
    consumerName: `payment-${hostname()}`,
  });
  stopEvents = ev.stop;
}

const app = createPaymentApp({
  logger,
  pool,
  redis,
  internalToken: config.INTERNAL_TOKEN,
  webhookSecret: config.WEBHOOK_SECRET,
  paymentService,
});

await startServer(app, {
  port: config.PORT,
  logger,
  onShutdown: [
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
