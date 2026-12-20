import { createHash } from 'node:crypto';
import type { Pool } from '@cinebook/db';
import { withTransaction } from '@cinebook/db';
import { badRequest, conflict, unprocessable, type AuthContext } from '@cinebook/http';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { BookingMetrics } from '../metrics/index.js';

const IdempotencyKeySchema = z.string().uuid();
const STALE_LOCK_SECONDS = 30;

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    sorted[key] = canonicalize(obj[key]);
  }
  return sorted;
}

export function computeRequestHash(method: string, path: string, body: unknown): string {
  const payload = JSON.stringify({
    method: method.toUpperCase(),
    path,
    body: canonicalize(body),
  });
  return createHash('sha256').update(payload).digest('hex');
}

interface IdempotencyRow {
  user_id: string;
  key: string;
  request_hash: string;
  status: 'IN_PROGRESS' | 'COMPLETED';
  response_code: number | null;
  response_body: unknown;
  locked_at: Date;
}

export function createIdempotencyMiddleware(options: {
  pool: Pool;
  metrics: BookingMetrics;
  /**
   * Optional non-authoritative fast-path check run AFTER checking for an existing completed key
   * and BEFORE inserting a new IN_PROGRESS row. Throwing here writes no idempotency row.
   */
  preCheck?: (req: Request) => Promise<void>;
}): RequestHandler {
  const { pool, metrics, preCheck } = options;

  return async (req: Request, res: Response, next: NextFunction) => {
    const auth = res.locals.auth as AuthContext | undefined;
    if (!auth?.userId) {
      next();
      return;
    }

    const rawKey = req.header('idempotency-key');
    const parsedKey = IdempotencyKeySchema.safeParse(rawKey?.trim());
    if (!parsedKey.success) {
      next(
        badRequest('IDEMPOTENCY_KEY_REQUIRED', 'A valid UUID Idempotency-Key header is required'),
      );
      return;
    }

    const key = parsedKey.data;
    const userId = auth.userId;
    const requestHash = computeRequestHash(
      req.method,
      req.originalUrl.split('?')[0] ?? req.path,
      req.body,
    );

    // Step 1 (when preCheck is configured): fast path rejects already-locked seats without
    // creating an idempotency row or touching Postgres write transactions, while still replaying
    // an existing COMPLETED key first.
    if (preCheck) {
      try {
        const existingCheck = await pool.query<IdempotencyRow>(
          `SELECT user_id, key, request_hash, status, response_code, response_body, locked_at
           FROM idempotency_keys
           WHERE user_id = $1 AND key = $2`,
          [userId, key],
        );
        const row = existingCheck.rows[0];
        if (row) {
          if (row.request_hash !== requestHash) {
            next(
              unprocessable(
                'IDEMPOTENCY_KEY_REUSED',
                'Idempotency-Key was already used with a different request payload',
              ),
            );
            return;
          }
          if (row.status === 'COMPLETED') {
            metrics.inc('idem_replays');
            res.setHeader('Idempotent-Replayed', 'true');
            res.status(row.response_code ?? 200).json(row.response_body);
            return;
          }
        } else {
          // No existing key: run Redis pre-check before touching Postgres writes.
          await preCheck(req);
        }
      } catch (err) {
        next(err);
        return;
      }
    }

    let acquired = false;
    try {
      const claim = await withTransaction(pool, async (client) => {
        const inserted = await client.query<IdempotencyRow>(
          `INSERT INTO idempotency_keys (user_id, key, request_hash, status, locked_at)
           VALUES ($1, $2, $3, 'IN_PROGRESS', now())
           ON CONFLICT (user_id, key) DO NOTHING
           RETURNING user_id, key, request_hash, status, response_code, response_body, locked_at`,
          [userId, key, requestHash],
        );
        if (inserted.rows[0]) {
          return { action: 'run' as const };
        }

        const existingRes = await client.query<IdempotencyRow>(
          `SELECT user_id, key, request_hash, status, response_code, response_body, locked_at
           FROM idempotency_keys
           WHERE user_id = $1 AND key = $2`,
          [userId, key],
        );
        const existing = existingRes.rows[0];
        if (!existing) {
          return { action: 'conflict_in_progress' as const };
        }

        if (existing.request_hash !== requestHash) {
          return { action: 'reused_different_body' as const };
        }

        if (existing.status === 'COMPLETED') {
          return {
            action: 'replay' as const,
            code: existing.response_code ?? 200,
            body: existing.response_body,
          };
        }

        // IN_PROGRESS: atomically take over only if older than 30 seconds (crashed first request).
        const takeover = await client.query<IdempotencyRow>(
          `UPDATE idempotency_keys
           SET locked_at = now()
           WHERE user_id = $1
             AND key = $2
             AND status = 'IN_PROGRESS'
             AND locked_at < now() - ($3::int * interval '1 second')
           RETURNING user_id`,
          [userId, key, STALE_LOCK_SECONDS],
        );
        if (takeover.rows[0]) {
          return { action: 'run' as const };
        }
        return { action: 'conflict_in_progress' as const };
      });

      if (claim.action === 'reused_different_body') {
        next(
          unprocessable(
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency-Key was already used with a different request payload',
          ),
        );
        return;
      }

      if (claim.action === 'replay') {
        metrics.inc('idem_replays');
        res.setHeader('Idempotent-Replayed', 'true');
        res.status(claim.code).json(claim.body);
        return;
      }

      if (claim.action === 'conflict_in_progress') {
        res.setHeader('Retry-After', '1');
        next(
          conflict(
            'REQUEST_IN_PROGRESS',
            'A request with this Idempotency-Key is currently in progress',
          ),
        );
        return;
      }

      acquired = true;
    } catch (err) {
      next(err);
      return;
    }

    if (!acquired) return;

    // Intercept res.json so we persist COMPLETED (status < 500) or delete the key (status >= 500)
    // before sending the response to the client.
    const originalJson = res.json.bind(res);
    let finalized = false;

    const persistOutcome = async (statusCode: number, body: unknown): Promise<void> => {
      if (finalized) return;
      finalized = true;
      if (statusCode >= 500) {
        await pool.query('DELETE FROM idempotency_keys WHERE user_id = $1 AND key = $2', [
          userId,
          key,
        ]);
      } else {
        await pool.query(
          `UPDATE idempotency_keys
           SET status = 'COMPLETED', response_code = $3, response_body = $4::jsonb
           WHERE user_id = $1 AND key = $2`,
          [userId, key, statusCode, JSON.stringify(body ?? null)],
        );
      }
    };

    res.json = ((body: unknown) => {
      const statusCode = res.statusCode || 200;
      persistOutcome(statusCode, body)
        .then(() => {
          originalJson(body);
        })
        .catch(() => {
          // Even if idempotency persistence fails, still return the real response to the caller.
          originalJson(body);
        });
      return res;
    }) as Response['json'];

    next();
  };
}
