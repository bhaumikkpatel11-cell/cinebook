import { STREAM_BOOKING, STREAM_PAYMENT } from '@cinebook/contracts/events';
import type { Pool } from '@cinebook/db';
import { createConsumer, createOutboxRelay } from '@cinebook/events';
import type { Logger } from '@cinebook/logger';
import type { RedisClient } from '@cinebook/redis';
import type { BookingTransitions } from '../services/transitions.js';

export async function startBookingEvents(options: {
  pool: Pool;
  redis: RedisClient;
  logger: Logger;
  transitions: BookingTransitions;
  consumerName: string;
}): Promise<{ stop: () => Promise<void>; outboxLagMs: () => Promise<number> }> {
  const { pool, redis, logger, transitions, consumerName } = options;

  const relay = createOutboxRelay({
    pool,
    redis,
    stream: STREAM_BOOKING,
    logger,
  });

  const consumer = createConsumer({
    redis,
    pool,
    stream: STREAM_PAYMENT,
    group: 'booking',
    consumer: consumerName,
    logger,
    handlers: {
      'payment.succeeded': async (event) => {
        await transitions.confirm(event.payload.bookingId, event.payload.paymentId);
      },
      'payment.failed': async (event) => {
        await transitions.fail(event.payload.bookingId, event.payload.reason);
      },
    },
  });

  relay.start();
  await consumer.start();

  return {
    async stop() {
      await consumer.stop();
      await relay.stop();
    },
    outboxLagMs: () => relay.outboxLagMs(),
  };
}
