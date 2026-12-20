import type { Logger } from '@cinebook/logger';
import { type RedisClient } from '@cinebook/redis';

const CHECK_SEAT_LOCKS_LUA = `
local taken = {}
for i = 1, #KEYS do
  if redis.call('EXISTS', KEYS[i]) == 1 then
    taken[#taken + 1] = ARGV[i]
  end
end
return taken
`;

const ACQUIRE_SEAT_LOCKS_LUA = `
local taken = {}
for i = 1, #KEYS do
  if redis.call('EXISTS', KEYS[i]) == 1 then
    taken[#taken + 1] = ARGV[i + 2]
  end
end
if #taken > 0 then
  return taken
end
for i = 1, #KEYS do
  redis.call('SET', KEYS[i], ARGV[1], 'PX', ARGV[2])
end
return {}
`;

const RELEASE_SEAT_LOCKS_LUA = `
local released = 0
for i = 1, #KEYS do
  if redis.call('GET', KEYS[i]) == ARGV[1] then
    redis.call('DEL', KEYS[i])
    released = released + 1
  end
end
return released
`;

export function seatLockKey(showId: string, seatCode: string): string {
  return `seat:${showId}:${seatCode}`;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Redis lock timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
    // Avoid unhandled rejection if the underlying promise rejects after timeout wins.
    promise.catch(() => undefined);
  }
}

export type CheckTakenResult =
  { status: 'free' } | { status: 'taken'; seats: string[] } | { status: 'bypassed' };

export type AcquireLockResult =
  { status: 'acquired' } | { status: 'taken'; seats: string[] } | { status: 'bypassed' };

export interface SeatLockManager {
  checkTaken(showId: string, seatCodes: string[]): Promise<CheckTakenResult>;
  acquire(
    showId: string,
    seatCodes: string[],
    bookingId: string,
    ttlMs: number,
  ): Promise<AcquireLockResult>;
  release(showId: string, seatCodes: string[], bookingId: string): Promise<number>;
}

export function createSeatLockManager(options: {
  redis: RedisClient;
  logger: Logger;
  timeoutMs: number;
}): SeatLockManager {
  const { redis, logger, timeoutMs } = options;

  redis.defineCommand('cbCheckSeatLocks', { lua: CHECK_SEAT_LOCKS_LUA });
  redis.defineCommand('cbAcquireSeatLocks', { lua: ACQUIRE_SEAT_LOCKS_LUA });
  redis.defineCommand('cbReleaseSeatLocks', { lua: RELEASE_SEAT_LOCKS_LUA });

  const callCheck = (keys: string[], args: string[]): Promise<string[]> => {
    const fn = (
      redis as unknown as {
        cbCheckSeatLocks: (numKeys: number, ...rest: string[]) => Promise<string[]>;
      }
    ).cbCheckSeatLocks;
    return fn.call(redis, keys.length, ...keys, ...args);
  };

  const callAcquire = (keys: string[], args: string[]): Promise<string[]> => {
    const fn = (
      redis as unknown as {
        cbAcquireSeatLocks: (numKeys: number, ...rest: string[]) => Promise<string[]>;
      }
    ).cbAcquireSeatLocks;
    return fn.call(redis, keys.length, ...keys, ...args);
  };

  const callRelease = (keys: string[], args: string[]): Promise<number> => {
    const fn = (
      redis as unknown as {
        cbReleaseSeatLocks: (numKeys: number, ...rest: string[]) => Promise<number>;
      }
    ).cbReleaseSeatLocks;
    return fn.call(redis, keys.length, ...keys, ...args);
  };

  return {
    async checkTaken(showId, seatCodes) {
      if (seatCodes.length === 0) return { status: 'free' };
      const keys = seatCodes.map((code) => seatLockKey(showId, code));
      try {
        const taken = await withTimeout(callCheck(keys, seatCodes), timeoutMs);
        if (Array.isArray(taken) && taken.length > 0) {
          return { status: 'taken', seats: taken.map(String) };
        }
        return { status: 'free' };
      } catch (err) {
        logger.warn({ err, showId, seats: seatCodes }, 'Redis seat pre-check bypassed');
        return { status: 'bypassed' };
      }
    },

    async acquire(showId, seatCodes, bookingId, ttlMs) {
      if (seatCodes.length === 0) return { status: 'acquired' };
      const keys = seatCodes.map((code) => seatLockKey(showId, code));
      const args = [bookingId, String(Math.max(1000, Math.round(ttlMs))), ...seatCodes];

      try {
        const taken = await withTimeout(callAcquire(keys, args), timeoutMs);
        if (Array.isArray(taken) && taken.length > 0) {
          return { status: 'taken', seats: taken.map(String) };
        }
        return { status: 'acquired' };
      } catch (err) {
        logger.warn(
          { err, showId, seats: seatCodes },
          'Redis seat lock bypassed; falling back to Postgres',
        );
        return { status: 'bypassed' };
      }
    },

    async release(showId, seatCodes, bookingId) {
      if (seatCodes.length === 0) return 0;
      const keys = seatCodes.map((code) => seatLockKey(showId, code));
      try {
        const count = await withTimeout(callRelease(keys, [bookingId]), timeoutMs);
        return typeof count === 'number' ? count : 0;
      } catch (err) {
        logger.warn(
          { err, showId, bookingId },
          'Redis seat lock release failed (will expire via TTL)',
        );
        return 0;
      }
    },
  };
}
