import { STREAM_BOOKING, STREAM_PAYMENT } from '@cinebook/contracts/events';
import { checkDb, type Pool } from '@cinebook/db';
import { createConsumer } from '@cinebook/events';
import { createApp } from '@cinebook/http';
import type { Logger } from '@cinebook/logger';
import { checkRedis, type RedisClient } from '@cinebook/redis';
import type { Express } from 'express';
import type { Transporter } from 'nodemailer';
import type { NotificationService } from './services/notifier.js';

export function createNotificationApp(options: {
  logger: Logger;
  pool: Pool;
  redis: RedisClient;
  transporter: Transporter;
}): Express {
  const { logger, pool, redis, transporter } = options;

  return createApp({
    service: 'notification-service',
    logger,
    readiness: async () => {
      const [db, cache, smtp] = await Promise.all([
        checkDb(pool),
        checkRedis(redis),
        transporter
          .verify()
          .then(() => 'ok' as const)
          .catch(() => 'fail' as const),
      ]);
      return { db, redis: cache, smtp };
    },
    routes() {
      // Event-driven service; no public HTTP routes.
    },
  });
}

export async function startNotificationConsumers(options: {
  pool: Pool;
  redis: RedisClient;
  logger: Logger;
  notifier: NotificationService;
  consumerName: string;
}): Promise<{ stop: () => Promise<void> }> {
  const { pool, redis, logger, notifier, consumerName } = options;

  const bookingConsumer = createConsumer({
    redis,
    pool,
    stream: STREAM_BOOKING,
    group: 'notification',
    consumer: consumerName,
    logger,
    handlers: {
      'booking.confirmed': (event, client) => notifier.handleBookingConfirmed(event, client),
      'booking.cancelled': (event, client) => notifier.handleBookingCancelled(event, client),
    },
  });

  const paymentConsumer = createConsumer({
    redis,
    pool,
    stream: STREAM_PAYMENT,
    group: 'notification',
    consumer: consumerName,
    logger,
    handlers: {
      'payment.refunded': (event, client) => notifier.handlePaymentRefunded(event, client),
    },
  });

  await Promise.all([bookingConsumer.start(), paymentConsumer.start()]);

  return {
    async stop() {
      await Promise.all([bookingConsumer.stop(), paymentConsumer.stop()]);
    },
  };
}
