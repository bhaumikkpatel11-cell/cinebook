import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import { createPool, type Pool } from '@cinebook/db';
import { createLogger } from '@cinebook/logger';
import { createRedis, type RedisClient } from '@cinebook/redis';
import { startPostgres, startRedis, type StartedContainer } from '@cinebook/testing';
import request from 'supertest';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createBookingApp } from '../src/app.js';
import { createCatalogClient } from '../src/catalog/client.js';
import { runBookingMigrations } from '../src/db/migrate.js';
import { DEMO_SEAT_CODE, DEMO_SHOW_ID, demoRequestContext } from '../src/demo/context.js';
import { createSeatLockManager } from '../src/locks/seat-locks.js';
import { createBookingMetrics } from '../src/metrics/index.js';
import { createBookingService } from '../src/services/booking.service.js';
import { createBookingTransitions } from '../src/services/transitions.js';

const INTERNAL_TOKEN = 'test-demo-internal-token-123456';

function silentLogger() {
  return createLogger({
    service: 'demo-test',
    level: 'silent',
    destination: new Writable({
      write(_c, _e, cb) {
        cb();
      },
    }),
  });
}

async function pollUntilDone(url: string, runId: string, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  const collected: Array<{ i: number; status: number; ms: number; servedBy: string }> = [];
  while (Date.now() < deadline) {
    const res = await request(url).get(`/demo/race/${runId}?since=${collected.length}`);
    expect(res.status).toBe(200);
    collected.push(...res.body.results);
    if (res.body.status === 'done') {
      return { body: res.body, collected };
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Demo race ${runId} timed out`);
}

describe('booking-service demo race integration', () => {
  let pg: StartedContainer;
  let redisC: StartedContainer;
  let pool: Pool;
  let redis: RedisClient;
  let server: HttpServer;
  let baseUrl: string;
  let redisLockAcquireCalls = 0;

  beforeAll(async () => {
    [pg, redisC] = await Promise.all([startPostgres(), startRedis()]);
    await runBookingMigrations(pg.url);
    pool = createPool({ connectionString: pg.url, max: 30, applicationName: 'demo-test' });
    redis = createRedis(redisC.url, { name: 'demo-test', enableOfflineQueue: true });

    const logger = silentLogger();
    const rawSeatLocks = createSeatLockManager({ redis, logger, timeoutMs: 250 });
    const wrappedSeatLocks = {
      checkTaken: (showId: string, seats: string[]) => {
        if (demoRequestContext.getStore()?.skipRedisLock) {
          return Promise.resolve({ status: 'bypassed' as const });
        }
        return rawSeatLocks.checkTaken(showId, seats);
      },
      acquire: (showId: string, seats: string[], bookingId: string, ttlMs: number) => {
        if (demoRequestContext.getStore()?.skipRedisLock) {
          return Promise.resolve({ status: 'bypassed' as const });
        }
        redisLockAcquireCalls += 1;
        return rawSeatLocks.acquire(showId, seats, bookingId, ttlMs);
      },
      release: (showId: string, seats: string[], bookingId: string) => {
        if (demoRequestContext.getStore()?.skipRedisLock) {
          return Promise.resolve(0);
        }
        return rawSeatLocks.release(showId, seats, bookingId);
      },
    };

    const rawMetrics = createBookingMetrics(redis);
    const metrics = {
      inc(name: Parameters<typeof rawMetrics.inc>[0]) {
        if (demoRequestContext.getStore()?.isDemo) return;
        rawMetrics.inc(name);
      },
      incConflictBucket(nowMs?: number) {
        if (demoRequestContext.getStore()?.isDemo) return;
        rawMetrics.incConflictBucket(nowMs);
      },
      read: rawMetrics.read.bind(rawMetrics),
    };

    const catalogClient = createCatalogClient({
      catalogUrl: 'http://127.0.0.1:9',
      internalToken: INTERNAL_TOKEN,
      redis,
      logger,
    });
    const bookingService = createBookingService({
      pool,
      redis,
      catalogClient,
      seatLocks: wrappedSeatLocks,
      metrics,
      holdTtlSec: 300,
      maxSeatsPerBooking: 6,
      bookingCutoffMin: 10,
    });
    const transitions = createBookingTransitions({
      pool,
      seatLocks: wrappedSeatLocks,
      cancelWindowMin: 120,
    });

    const holder: { app?: ReturnType<typeof createBookingApp> } = {};
    server = createServer((req, res) => {
      holder.app!(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;

    holder.app = createBookingApp({
      logger,
      pool,
      redis,
      instanceId: 'booking-demo-1',
      internalToken: INTERNAL_TOKEN,
      bookingService,
      transitions,
      metrics,
      seatLocks: wrappedSeatLocks,
      demoTargetUrls: [baseUrl],
    });
  });

  beforeEach(async () => {
    redisLockAcquireCalls = 0;
    await pool.query('TRUNCATE TABLE outbox, processed_events, booking_seats, bookings CASCADE');
    await redis.flushall();
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    await redis?.quit();
    await pool?.end();
    await Promise.all([pg?.stop(), redisC?.stop()]);
  });

  it('5. runs n=300 normal race -> 1 success, 299 conflicts, activeRowsForSeat=1, every index once', async () => {
    const startRes = await request(baseUrl).post('/demo/race').send({ n: 300, mode: 'normal' });
    expect(startRes.status).toBe(202);
    const { runId } = startRes.body as { runId: string };

    const { body, collected } = await pollUntilDone(baseUrl, runId);
    expect(body.summary.success).toBe(1);
    expect(body.summary.conflicts).toBe(299);
    expect(body.summary.other).toBe(0);
    expect(body.summary.doubleBookings).toBe(0);
    expect(body.summary.activeRowsForSeat).toBe(1);
    expect(collected).toHaveLength(300);
    expect(new Set(collected.map((r) => r.i)).size).toBe(300);
    expect(redisLockAcquireCalls).toBeGreaterThan(0);

    // Demo metrics must NOT pollute admin KPIs.
    expect(await redis.get('metrics:booking:holds_ok')).toBeNull();
  });

  it('6. runs n=300 redis-off race -> 1 success, 299 conflicts, and Redis lock code is never called', async () => {
    const startRes = await request(baseUrl).post('/demo/race').send({ n: 300, mode: 'redis-off' });
    expect(startRes.status).toBe(202);
    const { runId } = startRes.body as { runId: string };

    const { body, collected } = await pollUntilDone(baseUrl, runId);
    expect(body.summary.success).toBe(1);
    expect(body.summary.conflicts).toBe(299);
    expect(body.summary.other).toBe(0);
    expect(body.summary.activeRowsForSeat).toBe(1);
    expect(collected).toHaveLength(300);
    expect(redisLockAcquireCalls).toBe(0);
  });

  it('7. returns 409 DEMO_BUSY while running, then resets cleanly for next run', async () => {
    const first = await request(baseUrl).post('/demo/race').send({ n: 100, mode: 'normal' });
    expect(first.status).toBe(202);

    const second = await request(baseUrl).post('/demo/race').send({ n: 100, mode: 'normal' });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('DEMO_BUSY');
    expect(second.body.error.details.runId).toBe(first.body.runId);

    await pollUntilDone(baseUrl, first.body.runId);

    const third = await request(baseUrl).post('/demo/race').send({ n: 100, mode: 'normal' });
    expect(third.status).toBe(202);
    const done3 = await pollUntilDone(baseUrl, third.body.runId);
    expect(done3.body.summary.success).toBe(1);
    expect(done3.body.summary.activeRowsForSeat).toBe(1);
  });

  it('8. ignores x-cb-demo-redis-off header without a valid internal token', async () => {
    const res = await request(baseUrl)
      .post('/bookings/hold')
      .set('x-cb-demo-redis-off', '1')
      .set('x-user-id', uuidv7())
      .set('x-user-role', 'USER')
      .set('idempotency-key', uuidv7())
      .send({ showId: DEMO_SHOW_ID, seats: [DEMO_SEAT_CODE] });
    // Rejected by trustInternal / requireAuth because no valid internal token was sent.
    expect(res.status).toBe(401);
    expect(redisLockAcquireCalls).toBe(0);
  });
});
