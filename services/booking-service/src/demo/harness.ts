import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type { Pool } from '@cinebook/db';
import { conflict, notFound, validate } from '@cinebook/http';
import type { Logger } from '@cinebook/logger';
import type { RedisClient } from '@cinebook/redis';
import { Router, type Request, type Response } from 'express';
import { uuidv7 } from 'uuidv7';
import { z } from 'zod';
import { DEMO_SEAT_CODE, DEMO_SHOW_ID } from './context.js';

const LOCK_KEY = 'lock:demo-race';
const RUN_TTL_SEC = 3600;
const LOCK_TTL_MS = 120_000;

const RELEASE_LOCK_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

const StartRaceBody = z.object({
  n: z.coerce
    .number()
    .int()
    .refine((v) => v === 100 || v === 300 || v === 500 || v === 1000, {
      message: 'n must be 100, 300, 500, or 1000',
    }),
  mode: z.enum(['normal', 'redis-off']).default('normal'),
});

const RunParams = z.object({
  runId: z.string().uuid(),
});

const RunQuery = z.object({
  since: z.coerce.number().int().min(0).default(0),
});

export interface DemoResultEntry {
  i: number;
  status: number;
  ms: number;
  servedBy: string;
}

export interface DemoSummary {
  success: number;
  conflicts: number;
  other: number;
  doubleBookings: number;
  p50: number;
  p95: number;
  p99: number;
  durationMs: number;
  servedBy: Record<string, number>;
  activeRowsForSeat: number;
  winnerCode: string | null;
}

export function isValidInternalToken(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]!);
}

function metaKey(runId: string): string {
  return `demo:run:${runId}:meta`;
}

function resultsKey(runId: string): string {
  return `demo:run:${runId}:results`;
}

export function createDemoRouter(options: {
  pool: Pool;
  redis: RedisClient;
  internalToken: string;
  logger: Logger;
  targetUrls: string[];
}): Router {
  const { pool, redis, internalToken, logger, targetUrls } = options;
  const router = Router();
  const normalizedTargets = targetUrls.map((u) => u.trim().replace(/\/+$/, '')).filter(Boolean);
  // Bounded keep-alive pools per target origin prevent OS TCP SYN backlog drops during 1,000-user bursts.
  const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 64, maxFreeSockets: 32 });
  const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 64, maxFreeSockets: 32 });

  function postJson(
    urlStr: string,
    headers: Record<string, string>,
    body: string,
    timeoutMs: number,
  ): Promise<{ status: number; servedBy: string; text: string }> {
    const parsed = new URL(urlStr);
    const mod = parsed.protocol === 'https:' ? https : http;
    const agent = parsed.protocol === 'https:' ? httpsAgent : httpAgent;
    return new Promise((resolve, reject) => {
      const req = mod.request(
        {
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
          path: parsed.pathname + parsed.search,
          method: 'POST',
          headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) },
          agent,
          timeout: timeoutMs,
        },
        (resp) => {
          const chunks: Buffer[] = [];
          resp.on('data', (chunk: Buffer) => chunks.push(chunk));
          resp.on('end', () => {
            const rawServedBy = resp.headers['x-served-by'];
            const servedBy = Array.isArray(rawServedBy)
              ? (rawServedBy[0] ?? 'booking')
              : (rawServedBy ?? 'booking');
            resolve({
              status: resp.statusCode ?? 500,
              servedBy,
              text: Buffer.concat(chunks).toString('utf8'),
            });
          });
        },
      );
      req.on('timeout', () => {
        req.destroy(new Error(`Demo hold request timed out after ${timeoutMs}ms`));
      });
      req.on('error', reject);
      req.write(body);
      req.end();
    });
  }

  async function releaseLock(runId: string): Promise<void> {
    try {
      await redis.eval(RELEASE_LOCK_LUA, 1, LOCK_KEY, runId);
    } catch (err) {
      logger.warn({ err, runId }, 'Failed to release demo race lock');
    }
  }

  async function runRace(runId: string, n: number, mode: 'normal' | 'redis-off'): Promise<void> {
    const runStart = performance.now();
    let winnerCode: string | null = null;
    const latencies: number[] = [];
    const servedByCounts: Record<string, number> = {};
    let success = 0;
    let conflicts = 0;
    let other = 0;

    try {
      // 1. Reset demo show bookings + Redis seat key (no outbox rows emitted for demo).
      await pool.query(`UPDATE booking_seats SET active = false WHERE show_id = $1 AND active`, [
        DEMO_SHOW_ID,
      ]);
      await pool.query(
        `UPDATE bookings
         SET status = 'CANCELLED', close_reason = 'DEMO_RESET', version = version + 1, updated_at = now()
         WHERE show_id = $1 AND status IN ('PENDING', 'CONFIRMED')`,
        [DEMO_SHOW_ID],
      );
      await redis.del(`seat:${DEMO_SHOW_ID}:${DEMO_SEAT_CODE}`).catch(() => undefined);

      // Keep batch writes compact so 1,000 responses stream smoothly into Redis.
      const pendingBatch: string[] = [];
      let flushing = false;
      const flushBatch = async (force = false) => {
        if (flushing && !force) return;
        if (pendingBatch.length === 0) return;
        flushing = true;
        try {
          while (pendingBatch.length > 0) {
            const chunk = pendingBatch.splice(0, 100);
            await redis
              .multi()
              .rpush(resultsKey(runId), ...chunk)
              .expire(resultsKey(runId), RUN_TTL_SEC)
              .exec();
          }
        } catch {
          // Non-fatal for run correctness.
        } finally {
          flushing = false;
        }
      };

      // 2. Fire N concurrent real HTTP POST /bookings/hold requests round-robin across replicas.
      const tasks = Array.from({ length: n }, (_, i) => {
        const target = normalizedTargets[i % normalizedTargets.length]!;
        const userId = uuidv7();
        const idemKey = uuidv7();
        const reqStart = performance.now();

        const headers: Record<string, string> = {
          'content-type': 'application/json',
          'x-internal-token': internalToken,
          'x-user-id': userId,
          'x-user-role': 'USER',
          'idempotency-key': idemKey,
        };
        if (mode === 'redis-off') {
          headers['x-cb-demo-redis-off'] = '1';
        }

        const payload = JSON.stringify({ showId: DEMO_SHOW_ID, seats: [DEMO_SEAT_CODE] });
        return postJson(`${target}/bookings/hold`, headers, payload, 30_000)
          .then((resp) => {
            const ms = Math.round(performance.now() - reqStart);
            const { servedBy, status } = resp;
            latencies.push(ms);
            servedByCounts[servedBy] = (servedByCounts[servedBy] ?? 0) + 1;

            if (status === 201) {
              success += 1;
              try {
                const body = JSON.parse(resp.text) as { booking?: { id?: string } };
                if (body.booking?.id) {
                  winnerCode = `b_${body.booking.id.slice(-4)}`;
                }
              } catch {
                // ignore parse issue
              }
            } else if (status === 409) {
              conflicts += 1;
            } else {
              other += 1;
            }

            const entry: DemoResultEntry = { i, status, ms, servedBy };
            pendingBatch.push(JSON.stringify(entry));
            if (pendingBatch.length >= 25) {
              void flushBatch();
            }
          })
          .catch((err) => {
            logger.warn({ err, i, target }, 'Demo hold request failed');
            const ms = Math.round(performance.now() - reqStart);
            latencies.push(ms);
            other += 1;
            const entry: DemoResultEntry = { i, status: 500, ms, servedBy: 'error' };
            pendingBatch.push(JSON.stringify(entry));
          });
      });

      await Promise.all(tasks);
      await flushBatch(true);

      // 3. Verify directly in Postgres: active rows for (DEMO_SHOW_ID, E7) must be 1.
      const activeRes = await pool.query<{ c: string }>(
        `SELECT COUNT(*)::text AS c
         FROM booking_seats bs
         JOIN bookings b ON b.id = bs.booking_id
         WHERE bs.show_id = $1 AND bs.seat_code = $2 AND bs.active`,
        [DEMO_SHOW_ID, DEMO_SEAT_CODE],
      );
      const activeRowsForSeat = Number(activeRes.rows[0]?.c ?? 0);
      const doubleBookings = Math.max(0, activeRowsForSeat - 1);
      const durationMs = Math.round(performance.now() - runStart);

      latencies.sort((a, b) => a - b);
      const summary: DemoSummary = {
        success,
        conflicts,
        other,
        doubleBookings,
        p50: percentile(latencies, 50),
        p95: percentile(latencies, 95),
        p99: percentile(latencies, 99),
        durationMs,
        servedBy: servedByCounts,
        activeRowsForSeat,
        winnerCode,
      };

      await redis
        .multi()
        .hset(metaKey(runId), {
          status: 'done',
          n: String(n),
          mode,
          summary: JSON.stringify(summary),
        })
        .expire(metaKey(runId), RUN_TTL_SEC)
        .expire(resultsKey(runId), RUN_TTL_SEC)
        .exec();

      logger.info({ runId, n, mode, summary }, 'Demo concurrency race completed');
    } catch (err) {
      logger.error({ err, runId, n, mode }, 'Demo concurrency race failed');
      await redis
        .hset(metaKey(runId), {
          status: 'done',
          n: String(n),
          mode,
          summary: JSON.stringify({
            success,
            conflicts,
            other: other + Math.max(0, n - success - conflicts - other),
            doubleBookings: 0,
            p50: 0,
            p95: 0,
            p99: 0,
            durationMs: Math.round(performance.now() - runStart),
            servedBy: servedByCounts,
            activeRowsForSeat: 0,
            winnerCode,
          }),
        })
        .catch(() => undefined);
    } finally {
      await releaseLock(runId);
    }
  }

  router.post(
    '/demo/race',
    validate({ body: StartRaceBody }),
    async (req: Request, res: Response) => {
      const { n, mode } = req.body as z.infer<typeof StartRaceBody>;
      const runId = uuidv7();

      const acquired = await redis.set(LOCK_KEY, runId, 'PX', LOCK_TTL_MS, 'NX');
      if (acquired !== 'OK') {
        const runningRunId = await redis.get(LOCK_KEY).catch(() => null);
        throw conflict('DEMO_BUSY', 'Another demo race is currently running', {
          runId: runningRunId,
        });
      }

      await redis
        .multi()
        .hset(metaKey(runId), {
          status: 'running',
          n: String(n),
          mode,
          startedAt: new Date().toISOString(),
        })
        .expire(metaKey(runId), RUN_TTL_SEC)
        .exec();

      void runRace(runId, n, mode);
      res.status(202).json({ runId });
    },
  );

  router.get(
    '/demo/race/:runId',
    validate({ params: RunParams, query: RunQuery }),
    async (req: Request, res: Response) => {
      const runId = String(req.params.runId);
      const { since } = res.locals.query as z.infer<typeof RunQuery>;

      const meta = await redis.hgetall(metaKey(runId));
      if (!meta || !meta.status) {
        throw notFound('DEMO_RUN_NOT_FOUND', 'Demo run not found or expired');
      }

      const rawSlice = await redis.lrange(resultsKey(runId), since, -1);
      const results: DemoResultEntry[] = [];
      for (const raw of rawSlice) {
        try {
          results.push(JSON.parse(raw) as DemoResultEntry);
        } catch {
          // ignore malformed item
        }
      }

      const summary = meta.summary ? (JSON.parse(meta.summary) as DemoSummary) : null;

      res.status(200).json({
        runId,
        status: meta.status as 'running' | 'done',
        n: Number(meta.n ?? 0),
        mode: (meta.mode as 'normal' | 'redis-off') ?? 'normal',
        results,
        summary,
      });
    },
  );

  return router;
}
