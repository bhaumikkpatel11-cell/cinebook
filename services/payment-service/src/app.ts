import { timingSafeEqual } from 'node:crypto';
import {
  CreatePaymentRequest,
  PaymentListQuery,
  ProviderWebhookEvent,
} from '@cinebook/contracts/payment';
import { checkDb, type Pool } from '@cinebook/db';
import {
  createApp,
  requireAuth,
  trustInternal,
  unauthorized,
  validate,
  type AuthContext,
} from '@cinebook/http';
import type { Logger } from '@cinebook/logger';
import { checkRedis, type RedisClient } from '@cinebook/redis';
import express, {
  type Express,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import { z } from 'zod';
import { createPaymentAdminRouter } from './admin/router.js';
import { createPaymentIdempotencyMiddleware } from './middleware/idempotency.js';
import type { PaymentService } from './services/payment.service.js';
import { verifyWebhookSignature } from './webhooks/signature.js';

const IdParams = z.object({ id: z.string().uuid() });
const BookingIdParams = z.object({ bookingId: z.string().uuid() });

function requireInternalToken(expectedToken: string): RequestHandler {
  const expectedBuf = Buffer.from(expectedToken, 'utf8');
  return (req: Request, _res: Response, next: NextFunction) => {
    const incoming = req.header('x-internal-token') ?? '';
    const actualBuf = Buffer.from(incoming, 'utf8');
    if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
      next(unauthorized('INVALID_INTERNAL_TOKEN', 'Missing or invalid internal token'));
      return;
    }
    next();
  };
}

export function createPaymentApp(options: {
  logger: Logger;
  pool: Pool;
  redis: RedisClient;
  internalToken: string;
  webhookSecret: string;
  paymentService: PaymentService;
}): Express {
  const { logger, pool, redis, internalToken, webhookSecret, paymentService } = options;

  return createApp({
    service: 'payment-service',
    logger,
    parseJson: false,
    readiness: async () => {
      const [db, cache] = await Promise.all([checkDb(pool), checkRedis(redis)]);
      return { db, redis: cache };
    },
    routes(app) {
      // Provider webhook endpoint uses exact raw body bytes for HMAC verification.
      app.post(
        '/webhooks/provider',
        express.raw({ type: '*/*', limit: '100kb' }),
        async (req: Request, res: Response) => {
          const rawBody = Buffer.isBuffer(req.body)
            ? req.body
            : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}));

          const verified = verifyWebhookSignature({
            secret: webhookSecret,
            header: req.header('x-cb-signature'),
            rawBody,
          });
          if (!verified.ok) {
            throw unauthorized(verified.code, verified.message);
          }

          const event = ProviderWebhookEvent.parse(JSON.parse(rawBody.toString('utf8')));
          const result = await paymentService.handleWebhook(event);
          res.status(200).json(result);
        },
      );

      // JSON parser and internal auth trust for all remaining routes.
      app.use(express.json({ limit: '100kb' }));
      app.use(createPaymentAdminRouter({ pool, redis, internalToken }));
      app.use(trustInternal(internalToken));

      const idempotency = createPaymentIdempotencyMiddleware(pool);

      app.post(
        '/payments',
        requireAuth(),
        validate({ body: CreatePaymentRequest }),
        idempotency,
        async (req: Request, res: Response) => {
          const auth = res.locals.auth as AuthContext;
          const body = req.body as z.infer<typeof CreatePaymentRequest>;
          const result = await paymentService.createPayment({
            userId: auth.userId,
            bookingId: body.bookingId,
            scenario: body.scenario,
          });
          res.status(201).json(result);
        },
      );

      app.get(
        '/payments',
        requireAuth(),
        validate({ query: PaymentListQuery }),
        async (_req: Request, res: Response) => {
          const auth = res.locals.auth as AuthContext;
          const query = res.locals.query as z.infer<typeof PaymentListQuery>;
          const data = await paymentService.listByUserAndBooking(auth.userId, query.bookingId);
          res.status(200).json(data);
        },
      );

      app.get(
        '/payments/:id',
        requireAuth(),
        validate({ params: IdParams }),
        async (req: Request, res: Response) => {
          const auth = res.locals.auth as AuthContext;
          const payment = await paymentService.getById(String(req.params.id), auth.userId);
          res.status(200).json(payment);
        },
      );

      app.get(
        '/internal/payments/by-booking/:bookingId',
        requireInternalToken(internalToken),
        validate({ params: BookingIdParams }),
        async (req: Request, res: Response) => {
          const payment = await paymentService.getLatestByBookingInternal(
            String(req.params.bookingId),
          );
          if (!payment) {
            res.status(404).json({
              error: {
                code: 'PAYMENT_NOT_FOUND',
                message: 'No payment found for this booking',
                requestId: (res.locals.requestId as string | undefined) ?? 'unknown',
              },
            });
            return;
          }
          res.status(200).json(payment);
        },
      );
    },
  });
}
