import type { AuthUser } from '@cinebook/contracts/auth';
import type { InternalShowDetail } from '@cinebook/contracts/catalog';
import { STREAM_BOOKING, STREAM_PAYMENT } from '@cinebook/contracts/events';
import { checkDb, type Pool } from '@cinebook/db';
import { createConsumer } from '@cinebook/events';
import {
  AppError,
  conflict,
  createApp,
  httpClient,
  notFound,
  requireAuth,
  trustInternal,
  type AuthContext,
} from '@cinebook/http';
import type { Logger } from '@cinebook/logger';
import { checkRedis, type RedisClient } from '@cinebook/redis';
import type { Express, Request, Response } from 'express';
import type { Transporter } from 'nodemailer';
import { z } from 'zod';
import type { InternalBookingResponse, NotificationService } from './services/notifier.js';
import { generateQrPng, generateTicketPdf } from './ticket/render.js';

const TicketParams = z.object({ bookingId: z.string().uuid() });

export function createNotificationApp(options: {
  logger: Logger;
  pool: Pool;
  redis: RedisClient;
  transporter: Transporter;
  internalToken?: string;
  authUrl?: string;
  catalogUrl?: string;
  bookingUrl?: string;
}): Express {
  const {
    logger,
    pool,
    redis,
    transporter,
    internalToken = process.env.INTERNAL_TOKEN ?? '',
    authUrl = process.env.AUTH_URL ?? 'http://localhost:4001',
    catalogUrl = process.env.CATALOG_URL ?? 'http://localhost:4002',
    bookingUrl = process.env.BOOKING_URL ?? 'http://localhost:4003',
  } = options;

  const authClient = httpClient({
    baseUrl: authUrl,
    internalToken,
    timeoutMs: 3000,
    maxRetries: 2,
  });
  const catalogClient = httpClient({
    baseUrl: catalogUrl,
    internalToken,
    timeoutMs: 3000,
    maxRetries: 2,
  });
  const bookingClient = httpClient({
    baseUrl: bookingUrl,
    internalToken,
    timeoutMs: 3000,
    maxRetries: 2,
  });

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
    routes(app) {
      app.use(trustInternal(internalToken));

      // Express 5 (path-to-regexp v8) regex route for /tickets/<uuid>.pdf
      app.get(/^\/tickets\/([^/]+)\.pdf$/, requireAuth(), async (req: Request, res: Response) => {
        const auth = res.locals.auth as AuthContext;
        const parsedParams = TicketParams.safeParse({ bookingId: req.params[0] });
        if (!parsedParams.success) {
          throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
        }
        const bookingId = parsedParams.data.bookingId;

        let booking: InternalBookingResponse;
        try {
          booking = await bookingClient.get<InternalBookingResponse>(
            `/internal/bookings/${bookingId}`,
          );
        } catch (err) {
          if (err instanceof AppError && err.status === 404) {
            throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
          }
          throw err;
        }

        if (booking.userId !== auth.userId) {
          throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
        }
        if (booking.status !== 'CONFIRMED') {
          throw conflict(
            'INVALID_STATE',
            `Ticket PDF is only available for CONFIRMED bookings (current: ${booking.status})`,
          );
        }

        const [user, show] = await Promise.all([
          authClient.get<AuthUser>(`/internal/users/${booking.userId}`),
          catalogClient.get<InternalShowDetail>(`/internal/shows/${booking.showId}`),
        ]);

        const qrPng = await generateQrPng(`cinebook:booking:${bookingId}`);
        const pdfBuffer = await generateTicketPdf(
          {
            bookingId,
            movieTitle: show.movie.title,
            theaterName: show.theater.name,
            screenName: show.screen.name,
            startsAtIso: booking.showStartsAt || show.startsAt,
            seats: booking.seats.map((s) => s.code),
            totalPaise: booking.totalPaise,
            userName: user.name,
          },
          qrPng,
        );

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="cinebook-ticket-${bookingId.slice(0, 8)}.pdf"`,
        );
        res.status(200).send(pdfBuffer);
      });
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
