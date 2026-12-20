import { Writable } from 'node:stream';
import { STREAM_BOOKING, STREAM_DLQ, STREAM_PAYMENT } from '@cinebook/contracts/events';
import { createPool, type Pool } from '@cinebook/db';
import { createLogger } from '@cinebook/logger';
import { createRedis, type RedisClient } from '@cinebook/redis';
import { startPostgres, startRedis, type StartedContainer } from '@cinebook/testing';
import express from 'express';
import request from 'supertest';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createBookingAdminRouter } from '../src/admin/router.js';
import { runBookingMigrations } from '../src/db/migrate.js';
import { createBookingMetrics } from '../src/metrics/index.js';

const INTERNAL_TOKEN = 'test-admin-internal-token-12345';

function silentLogger() {
  return createLogger({
    service: 'booking-admin-test',
    level: 'silent',
    destination: new Writable({
      write(_c, _e, cb) {
        cb();
      },
    }),
  });
}

function makeApp(pool: Pool, redis: RedisClient) {
  const app = express();
  app.use(express.json());
  app.use(
    createBookingAdminRouter({
      pool,
      redis,
      metrics: createBookingMetrics(redis),
      internalToken: INTERNAL_TOKEN,
      logger: silentLogger(),
    }),
  );
  app.use(
    (
      err: { status?: number; code?: string; message?: string },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      res
        .status(err.status ?? 500)
        .json({ error: { code: err.code ?? 'INTERNAL', message: err.message ?? 'Error' } });
    },
  );
  return app;
}

describe('booking-service admin endpoints integration', () => {
  let pg: StartedContainer;
  let redisC: StartedContainer;
  let pool: Pool;
  let redis: RedisClient;
  let app: express.Express;

  beforeAll(async () => {
    [pg, redisC] = await Promise.all([startPostgres(), startRedis()]);
    await runBookingMigrations(pg.url);
    pool = createPool({ connectionString: pg.url, max: 10, applicationName: 'booking-admin-test' });
    redis = createRedis(redisC.url, { name: 'booking-admin-test', enableOfflineQueue: true });
    app = makeApp(pool, redis);
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE TABLE outbox, processed_events, booking_seats, bookings CASCADE');
    await redis.flushall();
  });

  afterAll(async () => {
    await redis?.quit();
    await pool?.end();
    await Promise.all([pg?.stop(), redisC?.stop()]);
  });

  const adminHeaders = {
    'x-internal-token': INTERNAL_TOKEN,
    'x-user-id': uuidv7(),
    'x-user-role': 'ADMIN',
  };

  it('1. returns accurate stats counts and 0 for missing Redis counters (never 500)', async () => {
    const showId = uuidv7();
    const bConfirmed = uuidv7();
    const bPending = uuidv7();
    const future = new Date(Date.now() + 86_400_000).toISOString();

    await pool.query(
      `INSERT INTO bookings (id, user_id, show_id, show_starts_at, status, total_paise, expires_at)
       VALUES ($1, $2, $3, $4, 'CONFIRMED', 32000, $5),
              ($6, $7, $3, $4, 'PENDING', 20000, $5)`,
      [bConfirmed, uuidv7(), showId, future, future, bPending, uuidv7()],
    );
    await pool.query(
      `INSERT INTO booking_seats (id, booking_id, show_id, seat_code, tier, price_paise, active)
       VALUES ($1, $2, $3, 'F7', 'PRIME', 32000, true),
              ($4, $5, $3, 'A1', 'CLASSIC', 20000, true)`,
      [uuidv7(), bConfirmed, showId, uuidv7(), bPending],
    );

    const res = await request(app).get('/admin/stats').set(adminHeaders);
    expect(res.status).toBe(200);
    expect(res.body.bookingsToday).toBe(2);
    expect(res.body.ticketsToday).toBe(1);
    expect(res.body.activeHolds).toBe(1);
    expect(res.body.holdsOk).toBe(0);
    expect(res.body.redisConflicts).toBe(0);
    expect(res.body.dbConflicts).toBe(0);
    expect(res.body.idemReplays).toBe(0);

    // USER role forbidden
    const forbidden = await request(app).get('/admin/stats').set({
      'x-internal-token': INTERNAL_TOKEN,
      'x-user-id': uuidv7(),
      'x-user-role': 'USER',
    });
    expect(forbidden.status).toBe(403);
  });

  it('2. returns 32 conflict buckets with zeros filled in and peak calculated', async () => {
    const nowMin = Math.floor(Date.now() / 60_000);
    await redis.set(`metrics:booking:conflicts:${nowMin - 2}`, '14');
    await redis.set(`metrics:booking:conflicts:${nowMin}`, '5');

    const res = await request(app).get('/admin/stats/conflicts?minutes=32').set(adminHeaders);
    expect(res.status).toBe(200);
    expect(res.body.buckets).toHaveLength(32);
    expect(res.body.peak).toBe(14);
    expect(res.body.buckets.at(-1).count).toBe(5);
    expect(res.body.buckets.at(-2).count).toBe(0);
    expect(res.body.buckets.at(-3).count).toBe(14);
  });

  it('3. reports streams/groups/DLQ (no userId/email), replays preserving eventId, and discards', async () => {
    const event = {
      eventId: uuidv7(),
      type: 'booking.confirmed',
      occurredAt: new Date().toISOString(),
      aggregateId: uuidv7(),
      version: 1,
      payload: { bookingId: uuidv7(), userId: 'secret-user-id', email: 'secret@example.com' },
    };
    await redis.xgroup('CREATE', STREAM_BOOKING, 'g-test', '0', 'MKSTREAM');
    await redis.xadd(STREAM_PAYMENT, '*', 'event', JSON.stringify(event));
    const dlqId = await redis.xadd(
      STREAM_DLQ,
      '*',
      'stream',
      STREAM_BOOKING,
      'group',
      'g-test',
      'error',
      'boom',
      'event',
      JSON.stringify(event),
    );

    const listRes = await request(app).get('/admin/system/streams').set(adminHeaders);
    expect(listRes.status).toBe(200);
    expect(listRes.body.dlqLength).toBe(1);
    expect(JSON.stringify(listRes.body.dlqEntries[0])).not.toContain('secret-user-id');
    expect(JSON.stringify(listRes.body.dlqEntries[0])).not.toContain('secret@example.com');
    expect(listRes.body.dlqEntries[0].eventType).toBe('booking.confirmed');

    // Replay re-adds to stream:booking preserving exact eventId and deletes from DLQ.
    const replayRes = await request(app)
      .post(`/admin/system/dlq/${encodeURIComponent(String(dlqId))}/replay`)
      .set(adminHeaders);
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.replayed).toBe(true);
    expect(await redis.xlen(STREAM_DLQ)).toBe(0);
    const bookingStreamRows = (await redis.xrange(STREAM_BOOKING, '-', '+')) as Array<
      [string, string[]]
    >;
    expect(bookingStreamRows).toHaveLength(1);
    expect(bookingStreamRows[0]![1][1]).toContain(event.eventId);

    // Discard removes entry.
    const dlqId2 = await redis.xadd(
      STREAM_DLQ,
      '*',
      'stream',
      STREAM_BOOKING,
      'group',
      'g-test',
      'error',
      'bad',
      'event',
      JSON.stringify(event),
    );
    const discardRes = await request(app)
      .delete(`/admin/system/dlq/${encodeURIComponent(String(dlqId2))}`)
      .set(adminHeaders);
    expect(discardRes.status).toBe(200);
    expect(await redis.xlen(STREAM_DLQ)).toBe(0);
  });

  it('4. returns show stats, active-count for cancel guard, and keyset internal/admin bookings', async () => {
    const showId = uuidv7();
    const b1 = uuidv7();
    const b2 = uuidv7();
    const future = new Date(Date.now() + 86_400_000).toISOString();

    await pool.query(
      `INSERT INTO bookings (id, user_id, show_id, show_starts_at, status, total_paise, expires_at)
       VALUES ($1, $2, $3, $4, 'CONFIRMED', 64000, $5),
              ($6, $7, $3, $4, 'PENDING', 20000, $5)`,
      [b1, uuidv7(), showId, future, future, b2, uuidv7()],
    );
    await pool.query(
      `INSERT INTO booking_seats (id, booking_id, show_id, seat_code, tier, price_paise, active)
       VALUES ($1, $2, $3, 'F7', 'PRIME', 32000, true),
              ($4, $2, $3, 'F8', 'PRIME', 32000, true),
              ($5, $6, $3, 'A1', 'CLASSIC', 20000, true)`,
      [uuidv7(), b1, showId, uuidv7(), uuidv7(), b2],
    );

    const statsRes = await request(app)
      .get(`/admin/shows/stats?showIds=${showId}`)
      .set(adminHeaders);
    expect(statsRes.status).toBe(200);
    expect(statsRes.body[showId]).toEqual({ sold: 2, held: 1, revenuePaise: 64000 });

    const activeRes = await request(app)
      .get(`/internal/shows/${showId}/active-count`)
      .set({ 'x-internal-token': INTERNAL_TOKEN });
    expect(activeRes.status).toBe(200);
    expect(activeRes.body).toEqual({ confirmed: 1, pending: 1 });

    const internalList = await request(app)
      .get('/internal/bookings?status=CONFIRMED&limit=10')
      .set({ 'x-internal-token': INTERNAL_TOKEN });
    expect(internalList.status).toBe(200);
    expect(internalList.body.items.map((x: { id: string }) => x.id)).toEqual([b1]);

    const adminBookings = await request(app)
      .get(`/admin/bookings?status=CONFIRMED&q=${b1.slice(0, 8)}`)
      .set(adminHeaders);
    expect(adminBookings.status).toBe(200);
    expect(adminBookings.body.items).toHaveLength(1);
    expect(adminBookings.body.items[0].email).toBeUndefined();
  });
});
