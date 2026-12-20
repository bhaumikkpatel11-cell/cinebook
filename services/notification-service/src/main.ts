import { hostname } from 'node:os';
import { createPool } from '@cinebook/db';
import { startServer } from '@cinebook/http';
import { createLogger } from '@cinebook/logger';
import { createRedis } from '@cinebook/redis';
import nodemailer from 'nodemailer';
import { createNotificationApp, startNotificationConsumers } from './app.js';
import { loadNotificationConfig } from './config.js';
import { runNotificationMigrations } from './db/migrate.js';
import { createNotificationService } from './services/notifier.js';

const config = loadNotificationConfig();
const logger = createLogger({ service: 'notification-service', level: config.LOG_LEVEL });

await runNotificationMigrations(config.DATABASE_URL);

const pool = createPool({
  connectionString: config.DATABASE_URL,
  max: 10,
  applicationName: 'notification-service',
});

const redis = createRedis(config.REDIS_URL, {
  name: 'notification-service',
  logger,
  enableOfflineQueue: true,
});

const transporter = nodemailer.createTransport({
  host: config.SMTP_HOST,
  port: config.SMTP_PORT,
  secure: false,
  connectionTimeout: 3000,
  greetingTimeout: 3000,
  socketTimeout: 5000,
});

const notifier = createNotificationService({
  transporter,
  mailFrom: config.MAIL_FROM,
  authUrl: config.AUTH_URL,
  catalogUrl: config.CATALOG_URL,
  bookingUrl: config.BOOKING_URL,
  internalToken: config.INTERNAL_TOKEN,
});

let stopConsumers: (() => Promise<void>) | null = null;
if (config.EVENTS_ENABLED) {
  const c = await startNotificationConsumers({
    pool,
    redis,
    logger,
    notifier,
    consumerName: `notification-${hostname()}`,
  });
  stopConsumers = c.stop;
}

const app = createNotificationApp({
  logger,
  pool,
  redis,
  transporter,
});

await startServer(app, {
  port: config.PORT,
  logger,
  onShutdown: [
    async () => {
      if (stopConsumers) await stopConsumers();
    },
    async () => {
      transporter.close();
    },
    async () => {
      await redis.quit();
    },
    async () => {
      await pool.end();
    },
  ],
});
