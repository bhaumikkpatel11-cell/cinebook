import { Writable } from 'node:stream';
import { createPool, type Pool } from '@cinebook/db';
import { createLogger } from '@cinebook/logger';
import { createRedis, type RedisClient } from '@cinebook/redis';
import { startPostgres, startRedis, type StartedContainer } from '@cinebook/testing';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runBookingMigrations } from '../src/db/migrate.js';
import {
  createSeatLockManager,
  seatLockKey,
  type SeatLockManager,
} from '../src/locks/seat-locks.js';
import { createBookingTransitions, type BookingTransitions } from '../src/services/transitions.js';
import { createExpiryWorker } from '../src/workers/expiry.js';

function silentLogger() {
  return createLogger({
    service: 'booking-workers-test',
    level: 'silent',
    destination: new Writable({
      write(_c, _e, cb) {
        cb();
      },
    }),
  });
}

async function seedPendingBooking(
  pool: Pool,
  redis: RedisClient,
  input: { showId: string; seatCode: string; expiresOffsetMs: number },
): Promise<string> {
  const bookingId = uuidv7();
  const userId = uuidv7();
  const showStartsAt = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
  const expiresAt = new Date(Date.now() + input.expiresOffsetMs).toISOString();

  await pool.query(
    `INSERT INTO bookings (id, user_id, show_id, show_starts_at, status, total_paise, expires_at)
     VALUES ($1, $2, $3, $4, 'PENDING', 20000, $5)`,
    [bookingId, userId, input.showId, showStartsAt, expiresAt],
  );
  await pool.query(
    `INSERT INTO booking_seats (id, booking_id, show_id, seat_code, tier, price_paise, active)
     VALUES ($1, $2, $3, $4, 'CLASSIC', 20000, true)`,
    [uuidv7(), bookingId, input.showId, input.seatCode],
  );
  await redis.set(seatLockKey(input.showId, input.seatCode), bookingId, 'PX', 60_000);
  return bookingId;
}

describe('booking-service expiry worker integration', () => {
  let pg: StartedContainer;
  let redisC: StartedContainer;
  let pool: Pool;
  let redis: RedisClient;
  let seatLocks: SeatLockManager;
  let transitions: BookingTransitions;
  const logger = silentLogger();

  beforeAll(async () => {
    [pg, redisC] = await Promise.all([startPostgres(), startRedis()]);
    await runBookingMigrations(pg.url);
    pool = createPool({ connectionString: pg.url, max: 20, applicationName: 'workers-test' });
    redis = createRedis(redisC.url, { name: 'workers-test', enableOfflineQueue: true });
    seatLocks = createSeatLockManager({ redis, logger, timeoutMs: 2000 });
    transitions = createBookingTransitions({ pool, seatLocks, cancelWindowMin: 120 });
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

  it('5. expires 500 abandoned PENDING bookings across 2 parallel workers exactly once in < 10s', async () => {
    const showId = uuidv7();
    const ids: string[] = [];
    for (let i = 0; i < 500; i++) {
      const rowChar = String.fromCharCode(65 + Math.floor(i / 25)); // A..T
      const seatNum = (i % 25) + 1; // 1..25
      ids.push(
        await seedPendingBooking(pool, redis, {
          showId,
          seatCode: `${rowChar}${seatNum}`,
          expiresOffsetMs: -10_000,
        }),
      );
    }

    const w1 = createExpiryWorker({
      pool,
      redis,
      seatLocks,
      logger,
      workerId: 'worker-1',
      batchSize: 100,
    });
    const w2 = createExpiryWorker({
      pool,
      redis,
      seatLocks,
      logger,
      workerId: 'worker-2',
      batchSize: 100,
    });

    const start = performance.now();
    let total1 = 0;
    let total2 = 0;
    for (let round = 0; round < 10; round++) {
      const [r1, r2] = await Promise.all([w1.runOnce(), w2.runOnce()]);
      total1 += r1.expiredCount;
      total2 += r2.expiredCount;
      if (r1.expiredCount === 0 && r2.expiredCount === 0) break;
    }
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(10_000);
    expect(total1 + total2).toBe(500);

    const bookingCounts = await pool.query<{ status: string; c: string }>(
      `SELECT status, count(*)::text AS c FROM bookings GROUP BY status`,
    );
    expect(bookingCounts.rows).toEqual([{ status: 'EXPIRED', c: '500' }]);

    const activeSeats = await pool.query<{ c: string }>(
      `SELECT count(*)::text AS c FROM booking_seats WHERE active = true`,
    );
    expect(activeSeats.rows[0]?.c).toBe('0');

    const outboxCount = await pool.query<{ c: string }>(
      `SELECT count(*)::text AS c FROM outbox WHERE type = 'booking.expired'`,
    );
    expect(outboxCount.rows[0]?.c).toBe('500');

    const lockKeys = await redis.keys(`seat:${showId}:*`);
    expect(lockKeys).toHaveLength(0);
    expect(Number(await redis.get('metrics:booking:expired_total'))).toBe(500);
  });

  it('6. never expires a booking that is confirmed in the same instant (100 concurrent races)', async () => {
    const showId = uuidv7();
    const worker = createExpiryWorker({
      pool,
      redis,
      seatLocks,
      logger,
      workerId: 'worker-race',
      batchSize: 100,
    });

    let confirmedCount = 0;
    let expiredCount = 0;

    for (let i = 0; i < 100; i++) {
      const rowChar = String.fromCharCode(65 + Math.floor(i / 20)); // A..E
      const seatNum = (i % 20) + 1; // 1..20
      const bookingId = await seedPendingBooking(pool, redis, {
        showId,
        seatCode: `${rowChar}${seatNum}`,
        // Tight boundary: expires just before now so both worker and confirm see it at once.
        expiresOffsetMs: -50,
      });

      const [confirmRes] = await Promise.all([
        transitions.confirm(bookingId, uuidv7()),
        worker.runOnce(),
      ]);

      const dbRes = await pool.query<{ status: string }>(
        `SELECT status FROM bookings WHERE id = $1`,
        [bookingId],
      );
      const finalStatus = dbRes.rows[0]?.status;
      expect(['CONFIRMED', 'EXPIRED']).toContain(finalStatus);
      if (finalStatus === 'CONFIRMED') {
        confirmedCount += 1;
        expect(confirmRes.outcome).toBe('CONFIRMED');
      } else {
        expiredCount += 1;
      }

      const outboxRes = await pool.query<{ type: string }>(
        `SELECT type FROM outbox WHERE aggregate_id = $1`,
        [bookingId],
      );
      const types = outboxRes.rows.map((r) => r.type);
      // Never emit both booking.confirmed and booking.expired for the same booking!
      expect(types.includes('booking.confirmed') && types.includes('booking.expired')).toBe(false);
    }

    expect(confirmedCount + expiredCount).toBe(100);
  });
});
