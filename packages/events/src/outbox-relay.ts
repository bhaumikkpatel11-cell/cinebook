import type { Pool } from '@cinebook/db';
import type { Logger } from '@cinebook/logger';
import type { RedisClient } from '@cinebook/redis';

export interface OutboxRelayOptions {
  pool: Pool;
  redis: RedisClient;
  stream: string;
  logger: Logger;
  batchSize?: number;
  intervalMs?: number;
  maxStreamLen?: number;
  /** Test-only hook invoked after pipelined XADD and before DB COMMIT. */
  beforeCommit?: (ids: string[]) => Promise<void> | void;
}

export interface OutboxRelay {
  start(): void;
  stop(): Promise<void>;
  runOnce(): Promise<number>;
  outboxLagMs(): Promise<number>;
}

export function createOutboxRelay(options: OutboxRelayOptions): OutboxRelay {
  const {
    pool,
    redis,
    stream,
    logger,
    batchSize = 100,
    intervalMs = 200,
    maxStreamLen = 100_000,
    beforeCommit,
  } = options;

  let running = false;
  let timer: NodeJS.Timeout | null = null;
  let activePass: Promise<number> | null = null;

  async function runOnce(): Promise<number> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query<{ id: string; payload: unknown }>(
        `SELECT id, payload
         FROM outbox
         WHERE published_at IS NULL
         ORDER BY created_at ASC, id ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [batchSize],
      );

      if (res.rows.length === 0) {
        await client.query('COMMIT');
        return 0;
      }

      const pipeline = redis.pipeline();
      const ids: string[] = [];
      for (const row of res.rows) {
        ids.push(row.id);
        pipeline.xadd(
          stream,
          'MAXLEN',
          '~',
          String(maxStreamLen),
          '*',
          'event',
          JSON.stringify(row.payload),
        );
      }

      const replies = await pipeline.exec();
      if (!replies) {
        throw new Error('Redis pipeline returned null during outbox relay');
      }
      for (const [err] of replies) {
        if (err) {
          throw err;
        }
      }

      if (beforeCommit) {
        await beforeCommit(ids);
      }

      await client.query(
        `UPDATE outbox
         SET published_at = now()
         WHERE id = ANY($1::uuid[])`,
        [ids],
      );
      await client.query('COMMIT');
      return ids.length;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  function scheduleNext(delayMs: number) {
    if (!running) return;
    timer = setTimeout(() => {
      timer = null;
      if (!running) return;
      const p = runOnce()
        .then((count) => {
          // Drain immediately if we hit a full batch; otherwise wait intervalMs.
          scheduleNext(count >= batchSize ? 10 : intervalMs);
          return count;
        })
        .catch((err) => {
          logger.warn({ err, stream }, 'Outbox relay pass failed; retrying');
          scheduleNext(Math.max(intervalMs, 500));
          return 0;
        })
        .finally(() => {
          if (activePass === p) {
            activePass = null;
          }
        });
      activePass = p;
    }, delayMs);
    timer.unref();
  }

  return {
    start() {
      if (running) return;
      running = true;
      scheduleNext(0);
    },

    async stop() {
      running = false;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (activePass) {
        await activePass;
      }
    },

    runOnce,

    async outboxLagMs() {
      const res = await pool.query<{ lag_ms: number | null }>(
        `SELECT EXTRACT(EPOCH FROM (now() - min(created_at))) * 1000 AS lag_ms
         FROM outbox
         WHERE published_at IS NULL`,
      );
      const val = Number(res.rows[0]?.lag_ms ?? 0);
      return Number.isFinite(val) && val > 0 ? Math.round(val) : 0;
    },
  };
}
