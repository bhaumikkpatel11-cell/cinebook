import { createHash } from 'node:crypto';
import type { Pool } from '@cinebook/db';
import { withTransaction } from '@cinebook/db';
import { badRequest, conflict, unprocessable, type AuthContext } from '@cinebook/http';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';

const IdempotencyKeySchema = z.string().uuid();
const STALE_LOCK_SECONDS = 30;

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    sorted[key] = canonicalize(obj[key]);
  }
  return sorted;
}

function computeRequestHash(method: string, path: string, body: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify({ method: method.toUpperCase(), path, body: canonicalize(body) }))
    .digest('hex');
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

export function createPaymentIdempotencyMiddleware(pool: Pool): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    const auth = res.locals.auth as AuthContext | undefined;
    if (!auth?.userId) {
      next();
      return;
    }

    const parsedKey = IdempotencyKeySchema.safeParse(req.header('idempotency-key')?.trim());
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

    let decision:
      | { action: 'PROCEED' }
      | { action: 'REPLAY'; code: number; body: unknown }
      | { action: 'MISMATCH' }
      | { action: 'IN_PROGRESS' };

    try {
      decision = await withTransaction(pool, async (client) => {
        const insertRes = await client.query(
          `INSERT INTO idempotency_keys (user_id, key, request_hash, status, locked_at)
           VALUES ($1, $2, $3, 'IN_PROGRESS', now())
           ON CONFLICT (user_id, key) DO NOTHING
           RETURNING key`,
          [userId, key, requestHash],
        );
        if (insertRes.rowCount === 1) {
          return { action: 'PROCEED' as const };
        }

        const existing = await client.query<IdempotencyRow>(
          `SELECT user_id, key, request_hash, status, response_code, response_body, locked_at
           FROM idempotency_keys
           WHERE user_id = $1 AND key = $2
           FOR UPDATE`,
          [userId, key],
        );
        const row = existing.rows[0];
        if (!row) return { action: 'PROCEED' as const };

        if (row.request_hash !== requestHash) return { action: 'MISMATCH' as const };
        if (row.status === 'COMPLETED') {
          return {
            action: 'REPLAY' as const,
            code: row.response_code ?? 200,
            body: row.response_body,
          };
        }

        const reclaimRes = await client.query(
          `UPDATE idempotency_keys
           SET locked_at = now()
           WHERE user_id = $1 AND key = $2
             AND status = 'IN_PROGRESS'
             AND locked_at < now() - ($3::int * interval '1 second')
           RETURNING key`,
          [userId, key, STALE_LOCK_SECONDS],
        );
        if (reclaimRes.rowCount === 1) return { action: 'PROCEED' as const };
        return { action: 'IN_PROGRESS' as const };
      });
    } catch (err) {
      next(err);
      return;
    }

    if (decision.action === 'MISMATCH') {
      next(
        unprocessable(
          'IDEMPOTENCY_KEY_REUSED',
          'Idempotency-Key was already used with a different request payload',
        ),
      );
      return;
    }
    if (decision.action === 'REPLAY') {
      res.setHeader('Idempotent-Replayed', 'true');
      res.status(decision.code).json(decision.body);
      return;
    }
    if (decision.action === 'IN_PROGRESS') {
      res.setHeader('Retry-After', '1');
      next(conflict('REQUEST_IN_PROGRESS', 'A request with this Idempotency-Key is in progress'));
      return;
    }

    let finalized = false;
    const origJson = res.json.bind(res);

    const persistOutcome = async (statusCode: number, body: unknown) => {
      if (finalized) return;
      finalized = true;
      try {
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
      } catch {
        // Best effort: stale lock reclaim handles rare DB failure on finalize.
      }
    };

    res.json = ((body: unknown) => {
      void persistOutcome(res.statusCode, body).finally(() => {
        origJson(body);
      });
      return res;
    }) as Response['json'];

    res.once('close', () => {
      if (!finalized && !res.writableEnded) {
        void pool
          .query('DELETE FROM idempotency_keys WHERE user_id = $1 AND key = $2', [userId, key])
          .catch(() => undefined);
      }
    });

    next();
  };
}
