import { timingSafeEqual } from 'node:crypto';
import {
  AvailabilityQuery,
  HoldRequest,
  InternalConfirmBody,
  InternalFailBody,
  MyBookingsQuery,
} from '@cinebook/contracts/booking';
import { checkDb, type Pool } from '@cinebook/db';
import {
  conflict,
  createApp,
  requireAuth,
  trustInternal,
  unauthorized,
  validate,
  type AuthContext,
} from '@cinebook/http';
import type { Logger } from '@cinebook/logger';
import { checkRedis, type RedisClient } from '@cinebook/redis';
import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { createBookingAdminRouter } from './admin/router.js';
import { demoRequestContext, DEMO_SHOW_ID } from './demo/context.js';
import { createDemoRouter } from './demo/harness.js';
import { createSeatLockManager, type SeatLockManager } from './locks/seat-locks.js';
import type { BookingMetrics } from './metrics/index.js';
import { createIdempotencyMiddleware } from './middleware/idempotency.js';
import { normalizeAndSortSeats, type BookingService } from './services/booking.service.js';
import type { BookingTransitions } from './services/transitions.js';

const IdParams = z.object({ id: z.string().uuid() });

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function requireInternalToken(internalToken: string): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    const provided = req.header('x-internal-token');
    if (!provided || !safeEqual(provided, internalToken)) {
      next(unauthorized('UNAUTHORIZED', 'Valid internal token required'));
      return;
    }
    next();
  };
}

export interface CreateBookingAppOptions {
  logger: Logger;
  pool: Pool;
  redis: RedisClient;
  instanceId: string;
  internalToken: string;
  bookingService: BookingService;
  transitions: BookingTransitions;
  metrics: BookingMetrics;
  seatLocks?: SeatLockManager;
  redisLockTimeoutMs?: number;
  demoTargetUrls?: string[];
}

export function createBookingApp(options: CreateBookingAppOptions): Express {
  const {
    logger,
    pool,
    redis,
    instanceId,
    internalToken,
    bookingService,
    transitions,
    metrics,
    demoTargetUrls,
    seatLocks = createSeatLockManager({
      redis,
      logger,
      timeoutMs: options.redisLockTimeoutMs ?? 200,
    }),
  } = options;

  return createApp({
    service: 'booking-service',
    logger,
    readiness: async () => {
      const [db, cache] = await Promise.all([checkDb(pool), checkRedis(redis)]);
      return { db, redis: cache };
    },
    routes(app) {
      // Identify which replica served every response.
      app.use((_req: Request, res: Response, next: NextFunction) => {
        res.setHeader('x-served-by', instanceId);
        next();
      });

      // Attach demo & redis-off context ONLY when header accompanies a valid internal token.
      app.use((req: Request, _res: Response, next: NextFunction) => {
        const body = req.body as { showId?: unknown } | undefined;
        const isDemo = body?.showId === DEMO_SHOW_ID;
        const wantsRedisOff = req.header('x-cb-demo-redis-off') === '1';
        const providedToken = req.header('x-internal-token') ?? '';
        const skipRedisLock = Boolean(wantsRedisOff && safeEqual(providedToken, internalToken));
        if (isDemo || skipRedisLock) {
          demoRequestContext.run({ isDemo, skipRedisLock }, () => next());
          return;
        }
        next();
      });

      // Admin & demo routers.
      app.use(createBookingAdminRouter({ pool, redis, metrics, internalToken, logger }));
      const resolvedDemoTargets =
        demoTargetUrls && demoTargetUrls.length > 0
          ? demoTargetUrls
          : (process.env.DEMO_TARGET_URLS ?? process.env.BOOKING_SELF_URLS ?? '')
              .split(',')
              .map((u) => u.trim())
              .filter(Boolean);
      if (resolvedDemoTargets.length > 0) {
        app.use(
          createDemoRouter({
            pool,
            redis,
            internalToken,
            logger,
            targetUrls: resolvedDemoTargets,
          }),
        );
      }

      app.use(trustInternal(internalToken));

      const idempotency = createIdempotencyMiddleware({
        pool,
        metrics,
        preCheck: async (req) => {
          const ctx = demoRequestContext.getStore();
          if (ctx?.skipRedisLock) return;
          const parsed = HoldRequest.safeParse(req.body);
          if (!parsed.success) return;
          const sorted = normalizeAndSortSeats(parsed.data.seats);
          const check = await seatLocks.checkTaken(parsed.data.showId, sorted);
          if (check.status === 'taken') {
            if (!ctx?.isDemo) {
              metrics.inc('holds_conflict');
              metrics.inc('redis_conflicts');
              metrics.incConflictBucket();
            }
            throw conflict('SEAT_TAKEN', 'One or more selected seats are already taken', {
              seats: check.seats,
            });
          }
          if (check.status === 'bypassed' && !ctx?.isDemo) {
            metrics.inc('redis_bypassed');
          }
        },
      });

      // Public & optional-auth read APIs.
      app.get(
        '/shows/:id/seats',
        validate({ params: IdParams }),
        async (req: Request, res: Response) => {
          const auth = res.locals.auth as AuthContext | undefined;
          const seatMap = await bookingService.getSeatMap(String(req.params.id), auth?.userId);
          res.status(200).json(seatMap);
        },
      );

      app.get(
        '/availability',
        validate({ query: AvailabilityQuery }),
        async (_req: Request, res: Response) => {
          const query = res.locals.query as z.infer<typeof AvailabilityQuery>;
          const data = await bookingService.getAvailability(query.showIds);
          res.status(200).json(data);
        },
      );

      // Authenticated booking APIs.
      app.post(
        '/bookings/hold',
        requireAuth(),
        validate({ body: HoldRequest }),
        idempotency,
        async (req: Request, res: Response) => {
          const auth = res.locals.auth as AuthContext;
          const body = req.body as z.infer<typeof HoldRequest>;
          const result = await bookingService.hold({
            userId: auth.userId,
            showId: body.showId,
            seats: body.seats,
          });
          res.status(201).json(result);
        },
      );

      app.delete(
        '/bookings/:id/hold',
        requireAuth(),
        validate({ params: IdParams }),
        async (req: Request, res: Response) => {
          const auth = res.locals.auth as AuthContext;
          await bookingService.release(String(req.params.id), auth.userId);
          res.status(204).end();
        },
      );

      app.get(
        '/bookings/:id',
        requireAuth(),
        validate({ params: IdParams }),
        async (req: Request, res: Response) => {
          const auth = res.locals.auth as AuthContext;
          const booking = await bookingService.getBookingById(String(req.params.id), auth);
          res.status(200).json(booking);
        },
      );

      app.post(
        '/bookings/:id/cancel',
        requireAuth(),
        validate({ params: IdParams }),
        async (req: Request, res: Response) => {
          const auth = res.locals.auth as AuthContext;
          const outcome = await transitions.cancelConfirmed(String(req.params.id), auth.userId);
          res.status(200).json(outcome);
        },
      );

      app.get(
        '/me/bookings',
        requireAuth(),
        validate({ query: MyBookingsQuery }),
        async (_req: Request, res: Response) => {
          const auth = res.locals.auth as AuthContext;
          const query = res.locals.query as z.infer<typeof MyBookingsQuery>;
          const page = await bookingService.getMyBookings({
            userId: auth.userId,
            status: query.status,
            cursor: query.cursor,
            limit: query.limit,
          });
          res.status(200).json(page);
        },
      );

      // Internal endpoints (internal token only).
      app.get(
        '/internal/bookings/:id',
        requireInternalToken(internalToken),
        validate({ params: IdParams }),
        async (req: Request, res: Response) => {
          const bookingId = String(req.params.id);
          const bookingRes = await pool.query<{
            id: string;
            user_id: string;
            show_id: string;
            status: string;
            total_paise: number;
            expires_at: Date;
            show_starts_at: Date;
          }>(
            `SELECT id, user_id, show_id, status, total_paise, expires_at, show_starts_at
             FROM bookings
             WHERE id = $1`,
            [bookingId],
          );
          const row = bookingRes.rows[0];
          if (!row) {
            res.status(404).json({
              error: {
                code: 'BOOKING_NOT_FOUND',
                message: 'Booking not found',
                requestId: (res.locals.requestId as string | undefined) ?? 'unknown',
              },
            });
            return;
          }
          const seatsRes = await pool.query<{
            seat_code: string;
            tier: string;
            price_paise: number;
          }>(
            `SELECT seat_code, tier, price_paise
             FROM booking_seats
             WHERE booking_id = $1
             ORDER BY seat_code ASC`,
            [bookingId],
          );
          res.status(200).json({
            id: row.id,
            userId: row.user_id,
            showId: row.show_id,
            status: row.status,
            totalPaise: row.total_paise,
            expiresAt: row.expires_at.toISOString(),
            showStartsAt: row.show_starts_at.toISOString(),
            seats: seatsRes.rows.map((s) => ({
              code: s.seat_code,
              tier: s.tier,
              pricePaise: s.price_paise,
            })),
          });
        },
      );

      app.post(
        '/internal/bookings/:id/confirm',
        requireInternalToken(internalToken),
        validate({ params: IdParams, body: InternalConfirmBody }),
        async (req: Request, res: Response) => {
          const body = req.body as z.infer<typeof InternalConfirmBody>;
          const outcome = await transitions.confirm(String(req.params.id), body.paymentId);
          res.status(200).json(outcome);
        },
      );

      app.post(
        '/internal/bookings/:id/fail',
        requireInternalToken(internalToken),
        validate({ params: IdParams, body: InternalFailBody }),
        async (req: Request, res: Response) => {
          const body = req.body as z.infer<typeof InternalFailBody>;
          const outcome = await transitions.fail(String(req.params.id), body.reason);
          res.status(200).json(outcome);
        },
      );

      app.post(
        '/internal/bookings/:id/expire',
        requireInternalToken(internalToken),
        validate({ params: IdParams }),
        async (req: Request, res: Response) => {
          const outcome = await transitions.expire(String(req.params.id));
          res.status(200).json(outcome);
        },
      );
    },
  });
}
