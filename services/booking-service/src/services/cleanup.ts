import type { Pool } from '@cinebook/db';
import type { Logger } from '@cinebook/logger';
import type { RedisClient } from '@cinebook/redis';
import { uuidv7 } from 'uuidv7';

const CLEANUP_LOCK_KEY = 'lock:booking-idem-cleanup';
const RELEASE_LOCK_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

export function startIdempotencyCleanup(options: {
  pool: Pool;
  redis: RedisClient;
  logger: Logger;
  intervalMs?: number;
}): () => void {
  const { pool, redis, logger, intervalMs = 24 * 60 * 60 * 1000 } = options;

  const runOnce = async () => {
    const token = uuidv7();
    let acquired = false;
    try {
      const reply = await redis.set(CLEANUP_LOCK_KEY, token, 'EX', 3600, 'NX');
      acquired = reply === 'OK';
    } catch {
      return;
    }
    if (!acquired) return;

    try {
      const res = await pool.query(
        `DELETE FROM idempotency_keys WHERE created_at < now() - interval '24 hours'`,
      );
      logger.info({ deleted: res.rowCount ?? 0 }, 'Cleaned up stale idempotency keys');
    } catch (err) {
      logger.error({ err }, 'Failed to clean up stale idempotency keys');
    } finally {
      try {
        await redis.eval(RELEASE_LOCK_LUA, 1, CLEANUP_LOCK_KEY, token);
      } catch {
        // Lock expires naturally.
      }
    }
  };

  const timer = setInterval(() => {
    void runOnce();
  }, intervalMs);
  timer.unref();

  return () => clearInterval(timer);
}
