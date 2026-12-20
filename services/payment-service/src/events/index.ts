import { STREAM_BOOKING, STREAM_PAYMENT } from '@cinebook/contracts/events';
import type { Pool } from '@cinebook/db';
import { createConsumer, createOutboxRelay } from '@cinebook/events';
import type { Logger } from '@cinebook/logger';
import type { RedisClient } from '@cinebook/redis';
import type { PaymentService } from '../services/payment.service.js';

export async function startPaymentEvents(options: {
  pool: Pool;
  redis: RedisClient;
  logger: Logger;
  paymentService: PaymentService;
  consumerName: string;
}): Promise<{ stop: () => Promise<void>; outboxLagMs: () => Promise<number> }> {
  const { pool, redis, logger, paymentService, consumerName } = options;

  const relay = createOutboxRelay({
    pool,
    redis,
    stream: STREAM_PAYMENT,
    logger,
  });

  const consumer = createConsumer({
    redis,
    pool,
    stream: STREAM_BOOKING,
    group: 'payment',
    consumer: consumerName,
    logger,
    handlers: {
      'booking.cancelled': async (event) => {
        await paymentService.initiateRefundForBooking(event.payload.bookingId);
      },
      'booking.late_payment': async (event) => {
        await paymentService.initiateRefundForBooking(event.payload.bookingId);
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
