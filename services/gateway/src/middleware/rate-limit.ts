import { randomBytes } from 'node:crypto';
import type { Logger } from '@cinebook/logger';
import { defineScript, type RedisClient } from '@cinebook/redis';

const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

redis.call("ZREMRANGEBYSCORE", key, "-inf", now - window)
local count = redis.call("ZCARD", key)

if count < limit then
  redis.call("ZADD", key, now, member)
  redis.call("PEXPIRE", key, window)
  local remaining = limit - count - 1
  return { 1, remaining, now + window }
end

local oldest = redis.call("ZRANGE", key, 0, 0, "WITHSCORES")
local resetAt = now + window
if oldest[2] then
  resetAt = tonumber(oldest[2]) + window
end
return { 0, 0, resetAt }
`;

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetUnixSec: number;
  retryAfterSec: number;
  failedOpen: boolean;
}

export interface RateLimiter {
  consume: (key: string, points: number, windowSec: number) => Promise<RateLimitResult>;
}

export interface RateLimiterOptions {
  timeoutMs?: number;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Redis rate-limit check timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref();

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export function createRedisRateLimiter(
  redis: RedisClient,
  logger: Logger,
  options: RateLimiterOptions = {},
): RateLimiter {
  const timeoutMs = options.timeoutMs ?? 250;
  const runSlidingWindow = defineScript<
    [string, number, number, number, string],
    [number, number, number]
  >(redis, 'slidingWindowRateLimit', SLIDING_WINDOW_LUA, 1);

  return {
    async consume(key: string, points: number, windowSec: number): Promise<RateLimitResult> {
      const nowMs = Date.now();
      const windowMs = windowSec * 1000;
      const member = `${nowMs}:${randomBytes(6).toString('hex')}`;

      try {
        const command = runSlidingWindow(key, nowMs, windowMs, points, member);
        // Prevent unhandled rejection if the underlying command rejects after timeout.
        command.catch(() => undefined);
        const [allowedFlag, remaining, resetMs] = await withTimeout(command, timeoutMs);
        const resetUnixSec = Math.ceil(resetMs / 1000);
        const retryAfterSec = Math.max(1, Math.ceil((resetMs - nowMs) / 1000));
        return {
          allowed: Number(allowedFlag) === 1,
          limit: points,
          remaining: Math.max(0, Number(remaining)),
          resetUnixSec,
          retryAfterSec,
          failedOpen: false,
        };
      } catch (err) {
        logger.warn({ err, key }, 'Rate limit Redis check failed; failing open');
        return {
          allowed: true,
          limit: points,
          remaining: points,
          resetUnixSec: Math.ceil((nowMs + windowMs) / 1000),
          retryAfterSec: 0,
          failedOpen: true,
        };
      }
    },
  };
}
