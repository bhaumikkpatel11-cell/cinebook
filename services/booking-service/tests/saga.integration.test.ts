import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import { STREAM_PAYMENT } from '@cinebook/contracts/events';
import { createPool, type Pool } from '@cinebook/db';
import { createConsumer } from '@cinebook/events';
import { createLogger } from '@cinebook/logger';
import { createRedis, type RedisClient } from '@cinebook/redis';
import { startPostgres, startRedis, type StartedContainer } from '@cinebook/testing';
import express from 'express';
import request from 'supertest';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createBookingApp } from '../src/app.js';
import { createCatalogClient } from '../src/catalog/client.js';
import { runBookingMigrations } from '../src/db/migrate.js';
import { startBookingEvents } from '../src/events/index.js';
import { createSeatLockManager } from '../src/locks/seat-locks.js';
import { createBookingMetrics } from '../src/metrics/index.js';
import { createBookingService } from '../src/services/booking.service.js';
import { createBookingTransitions } from '../src/services/transitions.js';
import { createMockProviderApp, signWebhookBody } from '../../mock-payment-provider/src/app.js';
import { startNotificationConsumers } from '../../notification-service/src/app.js';
import { runNotificationMigrations } from '../../notification-service/src/db/migrate.js';
import { createNotificationService } from '../../notification-service/src/services/notifier.js';
import { createPaymentApp } from '../../payment-service/src/app.js';
import { runPaymentMigrations } from '../../payment-service/src/db/migrate.js';
import { startPaymentEvents } from '../../payment-service/src/events/index.js';
import { createProviderClient } from '../../payment-service/src/provider/client.js';
import { createPaymentService } from '../../payment-service/src/services/payment.service.js';

const INTERNAL_TOKEN = 'saga-test-internal-token-123456';
const WEBHOOK_SECRET = 'saga-test-webhook-secret-123456';

function silentLogger(name: string) {
  return createLogger({
    service: name,
    level: 'silent',
    destination: new Writable({
      write(_c, _e, cb) {
        cb();
      },
    }),
  });
}

async function waitFor(fn: () => Promise<boolean>, timeoutMs = 15_000, stepMs = 80) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

function listen(app: express.Express): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

interface CapturedMail {
  to: string;
  subject: string;
  html: string;
  attachments: Array<{ filename?: string; cid?: string; contentType?: string }>;
}

describe('Phase 07 full payment + booking + notification saga (Testcontainers)', () => {
  let pg: StartedContainer;
  let redisC: StartedContainer;
  let bookingPool: Pool;
  let paymentPool: Pool;
  let notifPool: Pool;
  let redis: RedisClient;
  let redisEvents: RedisClient;

  let fakeCatalog: { server: http.Server; url: string };
  let fakeAuth: { server: http.Server; url: string };
  let mockProvider: ReturnType<typeof createMockProviderApp>;
  let providerSrv: { server: http.Server; url: string };
  let bookingSrv: { server: http.Server; url: string };
  let paymentSrv: { server: http.Server; url: string };

  let bookingEvents: { stop: () => Promise<void> } | null = null;
  let paymentEvents: { stop: () => Promise<void> } | null = null;
  let notifConsumers: { stop: () => Promise<void> } | null = null;

  let bookingTransitions: ReturnType<typeof createBookingTransitions>;
  const holdTtlSecRef = { value: 300 };

  const showId = uuidv7();
  const userId = uuidv7();
  const userEmail = 'saga-user@cinebook.dev';
  const showStartsAt = new Date(Date.now() + 6 * 3600_000).toISOString();
  const sentEmails: CapturedMail[] = [];
  let webhookHits = 0;
  let webhookDupes = 0;
  let forceWebhook500Once = false;

  beforeAll(async () => {
    [pg, redisC] = await Promise.all([startPostgres(), startRedis()]);
    const adminPool = createPool({ connectionString: pg.url, max: 4 });
    await adminPool.query('CREATE DATABASE cinebook_booking');
    await adminPool.query('CREATE DATABASE cinebook_payment');
    await adminPool.query('CREATE DATABASE cinebook_notification');
    await adminPool.end();

    const baseUrl = new URL(pg.url);
    const makeDbUrl = (dbName: string) => {
      const u = new URL(baseUrl.toString());
      u.pathname = `/${dbName}`;
      return u.toString();
    };

    const bookingDbUrl = makeDbUrl('cinebook_booking');
    const paymentDbUrl = makeDbUrl('cinebook_payment');
    const notifDbUrl = makeDbUrl('cinebook_notification');

    await Promise.all([
      runBookingMigrations(bookingDbUrl),
      runPaymentMigrations(paymentDbUrl),
      runNotificationMigrations(notifDbUrl),
    ]);

    bookingPool = createPool({ connectionString: bookingDbUrl, max: 12 });
    paymentPool = createPool({ connectionString: paymentDbUrl, max: 10 });
    notifPool = createPool({ connectionString: notifDbUrl, max: 8 });

    redis = createRedis(redisC.url, { name: 'saga-locks', enableOfflineQueue: true });
    redisEvents = createRedis(redisC.url, { name: 'saga-events', enableOfflineQueue: true });

    // Fake catalog + auth internal endpoints.
    const catApp = express();
    catApp.get('/internal/shows/:id', (_req, res) => {
      res.json({
        id: showId,
        startsAt: showStartsAt,
        endsAt: new Date(new Date(showStartsAt).getTime() + 140 * 60_000).toISOString(),
        format: '2D',
        language: 'English',
        version: 1,
        status: 'SCHEDULED',
        layoutVersion: 1,
        movie: {
          id: uuidv7(),
          title: 'Monsoon Protocol',
          runtimeMin: 140,
          certification: 'UA',
          posterUrl: null,
        },
        theater: {
          id: uuidv7(),
          name: 'Orion Luxe Cinemas',
          address: 'Rajajinagar',
          citySlug: 'bengaluru',
          cityName: 'Bengaluru',
        },
        screen: {
          id: uuidv7(),
          name: 'Audi 1',
          capacity: 20,
          layout: {
            rows: ['A', 'B'],
            seatsPerRow: 10,
            aisleAfter: [5],
            tiers: [
              { name: 'CLASSIC', rows: ['A'], price: 20000 },
              { name: 'PRIME', rows: ['B'], price: 32000 },
            ],
            blocked: [],
          },
        },
        tiers: [
          { name: 'CLASSIC', rows: ['A'], pricePaise: 20000 },
          { name: 'PRIME', rows: ['B'], pricePaise: 32000 },
        ],
      });
    });
    fakeCatalog = await listen(catApp);

    const authApp = express();
    authApp.get('/internal/users/:id', (_req, res) => {
      res.json({ id: userId, email: userEmail, name: 'Saga Tester', role: 'USER' });
    });
    fakeAuth = await listen(authApp);

    // Mock payment provider (fast delays for tests).
    mockProvider = createMockProviderApp({
      logger: silentLogger('mock-provider'),
      webhookSecret: WEBHOOK_SECRET,
      okDelayMs: 80,
      failDelayMs: 80,
      slowDelayMs: 2800,
      dupeIntervalMs: 40,
      refundDelayMs: 80,
      retryBaseMs: 60,
    });
    providerSrv = await listen(mockProvider.app);

    // Booking service.
    const seatLocks = createSeatLockManager({
      redis,
      logger: silentLogger('booking-locks'),
      timeoutMs: 300,
    });
    const metrics = createBookingMetrics(redis);
    const catalogClient = createCatalogClient({
      catalogUrl: fakeCatalog.url,
      internalToken: INTERNAL_TOKEN,
      redis,
      logger: silentLogger('booking-cat'),
    });

    const baseBookingService = createBookingService({
      pool: bookingPool,
      redis,
      catalogClient,
      seatLocks,
      metrics,
      holdTtlSec: 300,
      maxSeatsPerBooking: 6,
      bookingCutoffMin: 10,
    });
    const shortHoldService = createBookingService({
      pool: bookingPool,
      redis,
      catalogClient,
      seatLocks,
      metrics,
      holdTtlSec: 2,
      maxSeatsPerBooking: 6,
      bookingCutoffMin: 10,
    });
    const bookingServiceProxy: typeof baseBookingService = {
      ...baseBookingService,
      hold: (args) =>
        holdTtlSecRef.value === 2 ? shortHoldService.hold(args) : baseBookingService.hold(args),
    };

    bookingTransitions = createBookingTransitions({
      pool: bookingPool,
      seatLocks,
      cancelWindowMin: 120,
    });
    const bookingApp = createBookingApp({
      logger: silentLogger('booking'),
      pool: bookingPool,
      redis,
      instanceId: 'saga-booking-1',
      internalToken: INTERNAL_TOKEN,
      bookingService: bookingServiceProxy,
      transitions: bookingTransitions,
      metrics,
    });
    bookingSrv = await listen(bookingApp);

    // Payment service wrapper to observe webhook counts & simulate one 500 error.
    const paymentServiceInner = createPaymentService({
      pool: paymentPool,
      providerClient: createProviderClient({ providerUrl: providerSrv.url }),
      bookingUrl: bookingSrv.url,
      internalToken: INTERNAL_TOKEN,
      selfWebhookUrl: 'http://127.0.0.1:0/webhooks/provider', // updated below
    });

    const paymentServiceHolder: { current: ReturnType<typeof createPaymentService> } = {
      current: paymentServiceInner,
    };

    const paymentApp = express();
    paymentApp.post('/webhooks/provider', (req, _res, next) => {
      if (forceWebhook500Once) {
        forceWebhook500Once = false;
        _res.status(500).json({ error: 'simulated transient 500' });
        return;
      }
      next();
    });
    const realPaymentApp = createPaymentApp({
      logger: silentLogger('payment'),
      pool: paymentPool,
      redis,
      internalToken: INTERNAL_TOKEN,
      webhookSecret: WEBHOOK_SECRET,
      paymentService: {
        createPayment: (args) => paymentServiceHolder.current.createPayment(args),
        getById: (id, uid) => paymentServiceHolder.current.getById(id, uid),
        listByUserAndBooking: (uid, bid) =>
          paymentServiceHolder.current.listByUserAndBooking(uid, bid),
        getLatestByBookingInternal: (bid) =>
          paymentServiceHolder.current.getLatestByBookingInternal(bid),
        async handleWebhook(ev) {
          webhookHits += 1;
          const out = await paymentServiceHolder.current.handleWebhook(ev);
          if (out.duplicate) webhookDupes += 1;
          return out;
        },
        initiateRefundForBooking: (bid) =>
          paymentServiceHolder.current.initiateRefundForBooking(bid),
      },
    });
    paymentApp.use(realPaymentApp);
    paymentSrv = await listen(paymentApp);

    paymentServiceHolder.current = createPaymentService({
      pool: paymentPool,
      providerClient: createProviderClient({ providerUrl: providerSrv.url }),
      bookingUrl: bookingSrv.url,
      internalToken: INTERNAL_TOKEN,
      selfWebhookUrl: `${paymentSrv.url}/webhooks/provider`,
    });

    // Notification service with capturing fake transporter (no external SMTP needed).
    const transporter = {
      verify: async () => true,
      sendMail: async (mail: {
        to: string;
        subject: string;
        html?: string;
        attachments?: Array<{ filename?: string; cid?: string; contentType?: string }>;
      }) => {
        sentEmails.push({
          to: mail.to,
          subject: mail.subject,
          html: mail.html ?? '',
          attachments: (mail.attachments ?? []).map((a) => ({
            filename: a.filename,
            cid: a.cid,
            contentType: a.contentType,
          })),
        });
        return { messageId: uuidv7() };
      },
    } as unknown as Parameters<typeof createNotificationService>[0]['transporter'];

    const notifier = createNotificationService({
      transporter,
      mailFrom: 'tickets@cinebook.dev',
      authUrl: fakeAuth.url,
      catalogUrl: fakeCatalog.url,
      bookingUrl: bookingSrv.url,
      internalToken: INTERNAL_TOKEN,
    });

    bookingEvents = await startBookingEvents({
      pool: bookingPool,
      redis: redisEvents,
      logger: silentLogger('booking-events'),
      transitions: bookingTransitions,
      consumerName: 'saga-booking-1',
    });
    paymentEvents = await startPaymentEvents({
      pool: paymentPool,
      redis: redisEvents,
      logger: silentLogger('payment-events'),
      paymentService: paymentServiceHolder.current,
      consumerName: 'saga-payment-1',
    });
    notifConsumers = await startNotificationConsumers({
      pool: notifPool,
      redis: redisEvents,
      logger: silentLogger('notif-events'),
      notifier,
      consumerName: 'saga-notif-1',
    });
  });

  beforeEach(async () => {
    holdTtlSecRef.value = 300;
    sentEmails.length = 0;
    webhookHits = 0;
    webhookDupes = 0;
    forceWebhook500Once = false;
    await request(providerSrv.url).post('/v1/_control/mode').send({ mode: 'normal' });
  });

  afterAll(async () => {
    mockProvider?.clearTimers();
    await notifConsumers?.stop();
    await paymentEvents?.stop();
    await bookingEvents?.stop();
    await Promise.all([
      bookingSrv ? closeServer(bookingSrv.server) : Promise.resolve(),
      paymentSrv ? closeServer(paymentSrv.server) : Promise.resolve(),
      providerSrv ? closeServer(providerSrv.server) : Promise.resolve(),
      fakeCatalog ? closeServer(fakeCatalog.server) : Promise.resolve(),
      fakeAuth ? closeServer(fakeAuth.server) : Promise.resolve(),
    ]);
    await Promise.all([redisEvents?.quit(), redis?.quit()]);
    await Promise.all([bookingPool?.end(), paymentPool?.end(), notifPool?.end()]);
    await Promise.all([pg?.stop(), redisC?.stop()]);
  });

  async function holdSeats(seats: string[], uid = userId): Promise<string> {
    const res = await request(bookingSrv.url)
      .post('/bookings/hold')
      .set('x-internal-token', INTERNAL_TOKEN)
      .set('x-user-id', uid)
      .set('x-user-role', 'USER')
      .set('Idempotency-Key', uuidv7())
      .send({ showId, seats });
    expect(res.status).toBe(201);
    return res.body.booking.id as string;
  }

  async function createPayment(bookingId: string, scenario: string, key = uuidv7()) {
    return request(paymentSrv.url)
      .post('/payments')
      .set('x-internal-token', INTERNAL_TOKEN)
      .set('x-user-id', userId)
      .set('x-user-role', 'USER')
      .set('Idempotency-Key', key)
      .send({ bookingId, scenario });
  }

  async function getBookingStatus(bookingId: string): Promise<string> {
    const res = await request(bookingSrv.url)
      .get(`/internal/bookings/${bookingId}`)
      .set('x-internal-token', INTERNAL_TOKEN);
    return res.body.status as string;
  }

  async function getPaymentStatus(paymentId: string): Promise<string> {
    const res = await request(paymentSrv.url)
      .get(`/payments/${paymentId}`)
      .set('x-internal-token', INTERNAL_TOKEN)
      .set('x-user-id', userId)
      .set('x-user-role', 'USER');
    return res.body.status as string;
  }

  it('1. happy path: hold -> pay ok -> CONFIRMED + 1 email with QR PNG and PDF attachment', async () => {
    const bookingId = await holdSeats(['A1', 'A2']);
    const payRes = await createPayment(bookingId, 'ok');
    expect(payRes.status).toBe(201);

    await waitFor(async () => (await getBookingStatus(bookingId)) === 'CONFIRMED', 5000);
    await waitFor(
      async () => sentEmails.some((m) => m.subject.includes('Your CineBook ticket')),
      8000,
    );

    const ticketEmails = sentEmails.filter((m) => m.subject.includes('Your CineBook ticket'));
    expect(ticketEmails).toHaveLength(1);
    expect(ticketEmails[0]!.attachments.some((a) => a.cid === 'ticket-qr')).toBe(true);
    expect(ticketEmails[0]!.attachments.some((a) => a.contentType === 'application/pdf')).toBe(
      true,
    );
  });

  it('2. fail: pay fail -> payment FAILED, booking FAILED, seats free on seat map', async () => {
    const bookingId = await holdSeats(['A3']);
    const payRes = await createPayment(bookingId, 'fail');
    expect(payRes.status).toBe(201);
    const paymentId = payRes.body.payment.id as string;

    await waitFor(async () => (await getPaymentStatus(paymentId)) === 'FAILED');
    await waitFor(async () => (await getBookingStatus(bookingId)) === 'FAILED');

    const seatsRes = await request(bookingSrv.url).get(`/shows/${showId}/seats`);
    expect(seatsRes.body.booked).not.toContain('A3');
    expect(seatsRes.body.held).not.toContain('A3');
  });

  it('3. dupe: 5 identical webhooks -> 1 webhook_events row, 4 duplicates, 1 confirm, 1 email', async () => {
    const bookingId = await holdSeats(['A4']);
    const payRes = await createPayment(bookingId, 'dupe');
    expect(payRes.status).toBe(201);
    const paymentId = payRes.body.payment.id as string;

    await waitFor(async () => webhookHits >= 5, 10_000);
    await waitFor(async () => (await getBookingStatus(bookingId)) === 'CONFIRMED');
    await waitFor(
      async () => sentEmails.some((m) => m.subject.includes('Your CineBook ticket')),
      8000,
    );
    await new Promise((r) => setTimeout(r, 250));

    expect(webhookDupes).toBeGreaterThanOrEqual(4);
    const rowCount = await paymentPool.query<{ c: string }>(
      `SELECT count(*)::text AS c FROM webhook_events WHERE payload->'data'->>'reference' = $1`,
      [paymentId],
    );
    expect(rowCount.rows[0]?.c).toBe('1');
    expect(sentEmails.filter((m) => m.subject.includes('Your CineBook ticket'))).toHaveLength(1);
  });

  it('4. late payment: expired hold + slow payment -> EXPIRED + booking.late_payment -> auto REFUNDED + refund email', async () => {
    holdTtlSecRef.value = 2;
    const bookingId = await holdSeats(['A5']);
    const payRes = await createPayment(bookingId, 'slow');
    expect(payRes.status).toBe(201);
    const paymentId = payRes.body.payment.id as string;

    // Do NOT call /expire manually: transitions.confirm must expire the booking itself (Part 0.1).
    await waitFor(async () => (await getPaymentStatus(paymentId)) === 'REFUNDED', 15_000);
    await waitFor(async () => (await getBookingStatus(bookingId)) === 'EXPIRED', 5_000);
    await waitFor(
      async () => sentEmails.some((m) => m.subject.includes('Refund processed')),
      10_000,
    );
    expect(await getBookingStatus(bookingId)).toBe('EXPIRED');
    expect(await getPaymentStatus(paymentId)).toBe('REFUNDED');
  });

  it('5. idempotent create: same key 10x -> 1 payment; different key -> 409 PAYMENT_EXISTS', async () => {
    const bookingId = await holdSeats(['A6']);
    const key = uuidv7();

    const first = await createPayment(bookingId, 'ok', key);
    expect(first.status).toBe(201);
    const firstId = first.body.payment.id as string;

    for (let i = 0; i < 9; i++) {
      const replay = await createPayment(bookingId, 'ok', key);
      expect(replay.status).toBe(201);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body.payment.id).toBe(firstId);
    }

    const otherKey = await createPayment(bookingId, 'ok', uuidv7());
    expect(otherKey.status).toBe(409);
    expect(otherKey.body.error.code).toBe('PAYMENT_EXISTS');

    await waitFor(async () => (await getBookingStatus(bookingId)) === 'CONFIRMED');
  });

  it('6. security: bad signature -> 401, stale timestamp -> 401, retry after 500 succeeds', async () => {
    const rawBody = JSON.stringify({
      id: `evt_${uuidv7()}`,
      type: 'payment.succeeded',
      createdAt: new Date().toISOString(),
      data: { intentId: 'pi_missing', reference: uuidv7(), amountPaise: 20000 },
    });
    const nowSec = Math.floor(Date.now() / 1000);

    const badSig = await request(paymentSrv.url)
      .post('/webhooks/provider')
      .set('content-type', 'application/json')
      .set('x-cb-signature', `t=${nowSec},v1=${'0'.repeat(64)}`)
      .send(rawBody);
    expect(badSig.status).toBe(401);
    expect(badSig.body.error.code).toBe('BAD_SIGNATURE');

    const staleTs = nowSec - 600;
    const staleRes = await request(paymentSrv.url)
      .post('/webhooks/provider')
      .set('content-type', 'application/json')
      .set('x-cb-signature', signWebhookBody(WEBHOOK_SECRET, rawBody, staleTs))
      .send(rawBody);
    expect(staleRes.status).toBe(401);
    expect(staleRes.body.error.code).toBe('STALE_WEBHOOK');

    // Transient 500 retried by mock provider eventually confirms booking.
    const bookingId = await holdSeats(['A7']);
    forceWebhook500Once = true;
    const payRes = await createPayment(bookingId, 'ok');
    expect(payRes.status).toBe(201);
    await waitFor(async () => (await getBookingStatus(bookingId)) === 'CONFIRMED', 10_000);
  });

  it('7. cancel confirmed booking (>2h before show) -> REFUNDED + cancel & refund emails', async () => {
    const bookingId = await holdSeats(['A8']);
    const payRes = await createPayment(bookingId, 'ok');
    const paymentId = payRes.body.payment.id as string;

    await waitFor(async () => (await getBookingStatus(bookingId)) === 'CONFIRMED');
    sentEmails.length = 0;

    const cancelRes = await request(bookingSrv.url)
      .post(`/bookings/${bookingId}/cancel`)
      .set('x-internal-token', INTERNAL_TOKEN)
      .set('x-user-id', userId)
      .set('x-user-role', 'USER');
    expect(cancelRes.status).toBe(200);

    await waitFor(async () => (await getPaymentStatus(paymentId)) === 'REFUNDED', 10_000);
    await waitFor(
      async () =>
        sentEmails.some((m) => m.subject.includes('Booking cancelled')) &&
        sentEmails.some((m) => m.subject.includes('Refund processed')),
      10_000,
    );
  });

  it('8. crash mid-saga: stop booking consumer, complete payment, restart consumer -> CONFIRMED', async () => {
    const bookingId = await holdSeats(['B1']);
    await bookingEvents?.stop();
    bookingEvents = null;

    const payRes = await createPayment(bookingId, 'ok');
    const paymentId = payRes.body.payment.id as string;
    await waitFor(async () => (await getPaymentStatus(paymentId)) === 'SUCCEEDED');
    expect(await getBookingStatus(bookingId)).toBe('PENDING');

    // Restart a new consumer instance -> drains/claims payment.succeeded from stream:payment.
    bookingEvents = await startBookingEvents({
      pool: bookingPool,
      redis: redisEvents,
      logger: silentLogger('booking-events-2'),
      transitions: bookingTransitions,
      consumerName: 'saga-booking-2',
    });

    await waitFor(async () => (await getBookingStatus(bookingId)) === 'CONFIRMED', 10_000);
  });

  it('9. provider down -> 502 PROVIDER_UNAVAILABLE & payment FAILED; back to normal + new key works', async () => {
    const bookingId = await holdSeats(['B2']);
    await request(providerSrv.url).post('/v1/_control/mode').send({ mode: 'down' });

    const failPay = await createPayment(bookingId, 'ok');
    expect(failPay.status).toBe(502);
    expect(failPay.body.error.code).toBe('PROVIDER_UNAVAILABLE');

    await request(providerSrv.url).post('/v1/_control/mode').send({ mode: 'normal' });
    const retryPay = await createPayment(bookingId, 'ok');
    expect(retryPay.status).toBe(201);
    await waitFor(async () => (await getBookingStatus(bookingId)) === 'CONFIRMED', 10_000);
  });

  it('10. FAILED/EXPIRED booking never becomes CONFIRMED regardless of late payment.succeeded events', async () => {
    const bookingId = await holdSeats(['B3']);
    const failRes = await request(bookingSrv.url)
      .post(`/internal/bookings/${bookingId}/fail`)
      .set('x-internal-token', INTERNAL_TOKEN)
      .send({ reason: 'TEST_FAILED' });
    expect(failRes.status).toBe(200);
    expect(await getBookingStatus(bookingId)).toBe('FAILED');

    // Inject an out-of-order payment.succeeded event directly onto stream:payment.
    const consumerProbe = createConsumer({
      redis: redisEvents,
      pool: bookingPool,
      stream: STREAM_PAYMENT,
      group: 'probe-unused',
      consumer: 'probe',
      logger: silentLogger('probe'),
      handlers: {},
    });
    await consumerProbe.start();
    await consumerProbe.stop();

    await redisEvents.xadd(
      STREAM_PAYMENT,
      '*',
      'event',
      JSON.stringify({
        eventId: uuidv7(),
        type: 'payment.succeeded',
        occurredAt: new Date().toISOString(),
        aggregateId: uuidv7(),
        version: 1,
        payload: {
          paymentId: uuidv7(),
          bookingId,
          userId,
          amountPaise: 32000,
          providerRef: 'pi_late_oop',
        },
      }),
    );

    await new Promise((r) => setTimeout(r, 800));
    expect(await getBookingStatus(bookingId)).toBe('FAILED');
  });
});
