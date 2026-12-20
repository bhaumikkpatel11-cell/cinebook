import type { Pool } from '@cinebook/db';
import { withTransaction } from '@cinebook/db';
import type { Logger } from '@cinebook/logger';
import type { RedisClient } from '@cinebook/redis';
import type { SeatLockManager } from '../locks/seat-locks.js';
import { insertOutboxEvent } from '../services/transitions.js';

export interface ExpiryWorkerOptions {
  pool: Pool;
  redis: RedisClient;
  seatLocks: SeatLockManager;
  logger: Logger;
  workerId: string;
  intervalMs?: number;
  jitterRatio?: number;
  batchSize?: number;
}

export interface ExpiryPassResult {
  expiredCount: number;
  bookingIds: string[];
}

export interface ExpiryWorker {
  runOnce(): Promise<ExpiryPassResult>;
  start(): void;
  stop(): Promise<void>;
}

interface ExpiredTargetRow {
  id: string;
  user_id: string;
  show_id: string;
}

export function createExpiryWorker(options: ExpiryWorkerOptions): ExpiryWorker {
  const {
    pool,
    redis,
    seatLocks,
    logger,
    workerId,
    intervalMs = 5_000,
    jitterRatio = 0.15,
    batchSize = 100,
  } = options;

  let running = false;
  let timer: NodeJS.Timeout | null = null;
  let activePass: Promise<ExpiryPassResult> | null = null;

  async function runOnce(): Promise<ExpiryPassResult> {
    const toRelease: Array<{ bookingId: string; showId: string; seats: string[] }> = [];

    await withTransaction(pool, async (client) => {
      // Lock only unlocked expired PENDING rows in deterministic ID order so parallel workers never block or deadlock.
      const candidatesRes = await client.query<{ id: string }>(
        `SELECT id
         FROM bookings
         WHERE status = 'PENDING' AND expires_at < now()
         ORDER BY id
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [batchSize],
      );

      if (candidatesRes.rowCount === 0) return;

      for (const candidate of candidatesRes.rows) {
        const bookingRes = await client.query<ExpiredTargetRow>(
          `SELECT id, user_id, show_id
           FROM bookings
           WHERE id = $1 AND status = 'PENDING' AND expires_at < now()`,
          [candidate.id],
        );
        const row = bookingRes.rows[0];
        if (!row) continue;

        const seatsRes = await client.query<{ seat_code: string }>(
          `SELECT seat_code
           FROM booking_seats
           WHERE booking_id = $1
           ORDER BY seat_code ASC
           FOR UPDATE`,
          [row.id],
        );
        const seats = seatsRes.rows.map((s) => s.seat_code);

        await client.query(`UPDATE booking_seats SET active = false WHERE booking_id = $1`, [
          row.id,
        ]);
        const updated = await client.query(
          `UPDATE bookings
           SET status = 'EXPIRED',
               close_reason = 'HOLD_EXPIRED',
               version = version + 1,
               updated_at = now()
           WHERE id = $1 AND status = 'PENDING'`,
          [row.id],
        );
        if (updated.rowCount !== 1) continue;

        await insertOutboxEvent(client, 'booking.expired', row.id, {
          bookingId: row.id,
          showId: row.show_id,
          userId: row.user_id,
          seats,
          reason: 'HOLD_EXPIRED',
        });

        toRelease.push({ bookingId: row.id, showId: row.show_id, seats });
      }
    });

    if (toRelease.length === 0) {
      return { expiredCount: 0, bookingIds: [] };
    }

    // Release Redis keys strictly after Postgres COMMIT.
    for (const item of toRelease) {
      await seatLocks.release(item.showId, item.seats, item.bookingId);
    }

    // Update Redis counters (total + per-minute bucket for admin dashboard).
    const minuteBucket = Math.floor(Date.now() / 60_000);
    const minuteKey = `metrics:booking:expired:${minuteBucket}`;
    try {
      await redis
        .multi()
        .incrby('metrics:booking:expired_total', toRelease.length)
        .incrby(minuteKey, toRelease.length)
        .expire(minuteKey, 3600)
        .exec();
    } catch (err) {
      logger.warn({ err, workerId }, 'Failed to update expiry Redis metrics');
    }

    const bookingIds = toRelease.map((i) => i.bookingId);
    logger.info(
      { workerId, expiredCount: toRelease.length, bookingIds },
      'Expired abandoned seat holds',
    );
    return { expiredCount: toRelease.length, bookingIds };
  }

  function scheduleNext() {
    if (!running) return;
    const jitter = (Math.random() * 2 - 1) * jitterRatio;
    const delay = Math.max(100, Math.round(intervalMs * (1 + jitter)));
    timer = setTimeout(() => {
      timer = null;
      if (!running) return;
      const p = runOnce()
        .catch((err) => {
          logger.error({ err, workerId }, 'Expiry worker pass failed');
          return { expiredCount: 0, bookingIds: [] };
        })
        .finally(() => {
          if (activePass === p) activePass = null;
          scheduleNext();
        });
      activePass = p;
    }, delay);
    timer.unref();
  }

  return {
    runOnce,
    start() {
      if (running) return;
      running = true;
      logger.info({ workerId, intervalMs, batchSize }, 'Booking expiry worker started');
      scheduleNext();
    },
    async stop() {
      if (!running) return;
      running = false;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (activePass) {
        await activePass.catch(() => undefined);
      }
      logger.info({ workerId }, 'Booking expiry worker stopped');
    },
  };
}
