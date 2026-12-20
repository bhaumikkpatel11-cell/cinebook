import type { RedisClient } from '@cinebook/redis';

export type BookingMetricName =
  | 'holds_ok'
  | 'holds_conflict'
  | 'redis_conflicts'
  | 'db_conflicts'
  | 'redis_bypassed'
  | 'idem_replays';

const CONFLICT_BUCKET_TTL_SEC = 2 * 60 * 60; // 2 hours

export interface BookingMetrics {
  inc(name: BookingMetricName): void;
  incConflictBucket(nowMs?: number): void;
  read(name: BookingMetricName): Promise<number>;
}

export function createBookingMetrics(redis: RedisClient): BookingMetrics {
  const safeRun = (fn: () => Promise<unknown>) => {
    try {
      void fn().catch(() => undefined);
    } catch {
      // Metrics must never fail a request.
    }
  };

  return {
    inc(name) {
      safeRun(() => redis.incr(`metrics:booking:${name}`));
    },

    incConflictBucket(nowMs = Date.now()) {
      const epochMinute = Math.floor(nowMs / 60_000);
      const key = `metrics:booking:conflicts:${epochMinute}`;
      safeRun(async () => {
        const pipeline = redis.multi();
        pipeline.incr(key);
        pipeline.expire(key, CONFLICT_BUCKET_TTL_SEC);
        await pipeline.exec();
      });
    },

    async read(name) {
      try {
        const raw = await redis.get(`metrics:booking:${name}`);
        return raw ? Number(raw) : 0;
      } catch {
        return 0;
      }
    },
  };
}
