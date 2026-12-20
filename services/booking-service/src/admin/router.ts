import { timingSafeEqual } from 'node:crypto';
import { STREAM_BOOKING, STREAM_DLQ, STREAM_PAYMENT } from '@cinebook/contracts/events';
import type { Pool } from '@cinebook/db';
import {
  badRequest,
  notFound,
  requireRole,
  trustInternal,
  unauthorized,
  validate,
  type AuthContext,
} from '@cinebook/http';
import type { Logger } from '@cinebook/logger';
import type { RedisClient } from '@cinebook/redis';
import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import { z } from 'zod';
import type { BookingMetrics } from '../metrics/index.js';

const ConflictsQuery = z.object({
  minutes: z.coerce.number().int().min(1).max(120).default(32),
});

const ShowStatsQuery = z.object({
  showIds: z
    .string()
    .transform((s) =>
      s
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean),
    )
    .refine((ids) => ids.length <= 100, 'At most 100 showIds allowed')
    .refine(
      (ids) => ids.every((id) => z.string().uuid().safeParse(id).success),
      'All showIds must be valid UUIDs',
    ),
});

const AdminBookingsQuery = z.object({
  status: z.enum(['PENDING', 'CONFIRMED', 'FAILED', 'EXPIRED', 'CANCELLED']).optional(),
  showId: z.string().uuid().optional(),
  q: z.string().trim().max(64).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

const InternalBookingsQuery = z.object({
  status: z.enum(['PENDING', 'CONFIRMED', 'FAILED', 'EXPIRED', 'CANCELLED']).optional(),
  updatedSince: z.string().datetime().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

const IdParams = z.object({ id: z.string().uuid() });
const DlqIdParams = z.object({ id: z.string().min(1).max(64) });

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function requireInternalToken(internalToken: string): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    const provided = req.header('x-internal-token');
    if (!provided || !safeEqual(provided, internalToken)) {
      next(unauthorized('UNAUTHORIZED', 'Valid internal token required'));
      return;
    }
    next();
  };
}

/** Returns UTC ISO start timestamp for the current day in Asia/Kolkata (+05:30). */
function getIstTodayStart(): Date {
  const now = new Date();
  const istStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  return new Date(`${istStr}T00:00:00+05:30`);
}

function encodeCursor(ts: Date, id: string): string {
  return Buffer.from(JSON.stringify({ t: ts.toISOString(), id }), 'utf8').toString('base64url');
}

function decodeCursor(raw?: string): { ts: Date; id: string } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as {
      t?: string;
      id?: string;
    };
    if (typeof parsed.t !== 'string' || typeof parsed.id !== 'string') return null;
    const d = new Date(parsed.t);
    if (Number.isNaN(d.getTime())) return null;
    return { ts: d, id: parsed.id };
  } catch {
    return null;
  }
}

function fieldsToRecord(fields: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < fields.length; i += 2) {
    const key = fields[i];
    const val = fields[i + 1];
    if (key !== undefined && val !== undefined) {
      out[key] = val;
    }
  }
  return out;
}

function parseXinfoGroups(raw: unknown): Array<{
  name: string;
  consumers: number;
  pending: number;
  lag: number;
}> {
  if (!Array.isArray(raw)) return [];
  const groups: Array<{ name: string; consumers: number; pending: number; lag: number }> = [];
  for (const entry of raw) {
    if (!Array.isArray(entry)) continue;
    const map: Record<string, unknown> = {};
    for (let i = 0; i < entry.length; i += 2) {
      const key = String(entry[i]);
      map[key] = entry[i + 1];
    }
    groups.push({
      name: String(map.name ?? 'unknown'),
      consumers: Number(map.consumers ?? 0),
      pending: Number(map.pending ?? 0),
      lag: map.lag === null || map.lag === undefined ? 0 : Number(map.lag),
    });
  }
  return groups;
}

async function safeGetNumber(redis: RedisClient, key: string): Promise<number> {
  try {
    const raw = await redis.get(key);
    const n = raw ? Number(raw) : 0;
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

export function createBookingAdminRouter(options: {
  pool: Pool;
  redis: RedisClient;
  metrics: BookingMetrics;
  internalToken: string;
  logger: Logger;
}): Router {
  const { pool, redis, metrics, internalToken, logger } = options;
  const router = Router();

  const adminAuth = [trustInternal(internalToken), requireRole('ADMIN')];

  router.get('/admin/stats', ...adminAuth, async (_req: Request, res: Response) => {
    const istStart = getIstTodayStart();

    const [
      bookingsRes,
      ticketsRes,
      activeHoldsRes,
      expiredTodayRes,
      outboxLagRes,
      holdsOk,
      holdConflicts,
      redisConflicts,
      dbConflicts,
      redisBypassed,
      idemReplays,
      expiredTotal,
    ] = await Promise.all([
      pool.query<{ c: string }>(
        `SELECT count(*)::text AS c
         FROM bookings
         WHERE created_at >= $1
           AND close_reason IS DISTINCT FROM 'DEMO_RESET'`,
        [istStart],
      ),
      pool.query<{ c: string }>(
        `SELECT count(*)::text AS c
         FROM booking_seats bs
         JOIN bookings b ON b.id = bs.booking_id
         WHERE b.status = 'CONFIRMED'
           AND b.updated_at >= $1
           AND bs.active`,
        [istStart],
      ),
      pool.query<{ c: string }>(
        `SELECT count(*)::text AS c
         FROM bookings
         WHERE status = 'PENDING' AND expires_at > now()`,
      ),
      pool.query<{ c: string }>(
        `SELECT count(*)::text AS c
         FROM bookings
         WHERE status = 'EXPIRED' AND updated_at >= $1`,
        [istStart],
      ),
      pool.query<{ lag_ms: string }>(
        `SELECT COALESCE(
           EXTRACT(EPOCH FROM (now() - MIN(created_at))) * 1000,
           0
         )::bigint::text AS lag_ms
         FROM outbox
         WHERE published_at IS NULL`,
      ),
      metrics.read('holds_ok'),
      metrics.read('holds_conflict'),
      metrics.read('redis_conflicts'),
      metrics.read('db_conflicts'),
      metrics.read('redis_bypassed'),
      metrics.read('idem_replays'),
      safeGetNumber(redis, 'metrics:booking:expired_total'),
    ]);

    res.status(200).json({
      bookingsToday: Number(bookingsRes.rows[0]?.c ?? 0),
      ticketsToday: Number(ticketsRes.rows[0]?.c ?? 0),
      activeHolds: Number(activeHoldsRes.rows[0]?.c ?? 0),
      holdsOk,
      holdConflicts,
      redisConflicts,
      dbConflicts,
      redisBypassed,
      idemReplays,
      expiredToday: Number(expiredTodayRes.rows[0]?.c ?? expiredTotal),
      outboxLagMs: Number(outboxLagRes.rows[0]?.lag_ms ?? 0),
    });
  });

  router.get(
    '/admin/stats/conflicts',
    ...adminAuth,
    validate({ query: ConflictsQuery }),
    async (_req: Request, res: Response) => {
      const { minutes } = res.locals.query as z.infer<typeof ConflictsQuery>;
      const nowMin = Math.floor(Date.now() / 60_000);
      const startMin = nowMin - minutes + 1;
      const keys: string[] = [];
      for (let m = startMin; m <= nowMin; m++) {
        keys.push(`metrics:booking:conflicts:${m}`);
      }

      let values: Array<string | null> = [];
      try {
        values = await redis.mget(...keys);
      } catch {
        values = keys.map(() => null);
      }

      let peak = 0;
      const buckets = keys.map((_, idx) => {
        const epochMinute = startMin + idx;
        const count = values[idx] ? Math.max(0, Number(values[idx]) || 0) : 0;
        if (count > peak) peak = count;
        const d = new Date(epochMinute * 60_000);
        const label = new Intl.DateTimeFormat('en-IN', {
          timeZone: 'Asia/Kolkata',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).format(d);
        return { epochMinute, label, count };
      });

      res.status(200).json({ minutes, peak, buckets });
    },
  );

  router.get('/admin/system/streams', ...adminAuth, async (_req: Request, res: Response) => {
    const readStream = async (name: string) => {
      try {
        const [length, rawGroups] = await Promise.all([
          redis.xlen(name),
          redis.xinfo('GROUPS', name).catch(() => []),
        ]);
        return { name, length, groups: parseXinfoGroups(rawGroups) };
      } catch {
        return { name, length: 0, groups: [] };
      }
    };

    const [bookingStream, paymentStream, dlqLength, dlqRaw] = await Promise.all([
      readStream(STREAM_BOOKING),
      readStream(STREAM_PAYMENT),
      redis.xlen(STREAM_DLQ).catch(() => 0),
      redis.xrevrange(STREAM_DLQ, '+', '-', 'COUNT', 20).catch(() => []),
    ]);

    const dlqEntries = (dlqRaw as Array<[string, string[]]>).map(([id, fields]) => {
      const rec = fieldsToRecord(fields);
      let eventType = 'unknown';
      let occurredAt: string | null = null;
      if (rec.event) {
        try {
          const parsed = JSON.parse(rec.event) as { type?: string; occurredAt?: string };
          if (typeof parsed.type === 'string') eventType = parsed.type;
          if (typeof parsed.occurredAt === 'string') occurredAt = parsed.occurredAt;
        } catch {
          eventType = 'malformed';
        }
      }
      // Never include userIds or emails in DLQ summaries.
      return {
        id,
        stream: rec.stream ?? 'unknown',
        group: rec.group ?? 'unknown',
        error: rec.error ?? 'unknown error',
        eventType,
        occurredAt,
      };
    });

    res.status(200).json({
      streams: [bookingStream, paymentStream],
      dlqLength,
      dlqEntries,
    });
  });

  router.post(
    '/admin/system/dlq/:id/replay',
    ...adminAuth,
    validate({ params: DlqIdParams }),
    async (req: Request, res: Response) => {
      const auth = res.locals.auth as AuthContext;
      const dlqId = String(req.params.id);
      const rows = (await redis.xrange(STREAM_DLQ, dlqId, dlqId)) as Array<[string, string[]]>;
      const entry = rows[0];
      if (!entry) {
        throw notFound('DLQ_ENTRY_NOT_FOUND', 'DLQ entry not found');
      }
      const rec = fieldsToRecord(entry[1]);
      if (!rec.stream || !rec.event) {
        throw badRequest('INVALID_DLQ_ENTRY', 'DLQ entry is missing target stream or event');
      }
      const replayedStreamId = await redis.xadd(rec.stream, '*', 'event', rec.event);
      await redis.xdel(STREAM_DLQ, dlqId);

      logger.info(
        {
          action: 'dlq.replay',
          dlqId,
          stream: rec.stream,
          group: rec.group,
          replayedStreamId,
          userId: auth.userId,
        },
        'Admin replayed DLQ event',
      );
      res.status(200).json({ replayed: true, stream: rec.stream, streamId: replayedStreamId });
    },
  );

  router.delete(
    '/admin/system/dlq/:id',
    ...adminAuth,
    validate({ params: DlqIdParams }),
    async (req: Request, res: Response) => {
      const auth = res.locals.auth as AuthContext;
      const dlqId = String(req.params.id);
      const deleted = await redis.xdel(STREAM_DLQ, dlqId);
      if (deleted === 0) {
        throw notFound('DLQ_ENTRY_NOT_FOUND', 'DLQ entry not found');
      }

      logger.info(
        { action: 'dlq.discard', dlqId, userId: auth.userId },
        'Admin discarded DLQ event',
      );
      res.status(200).json({ discarded: true, id: dlqId });
    },
  );

  router.get(
    '/admin/shows/stats',
    ...adminAuth,
    validate({ query: ShowStatsQuery }),
    async (_req: Request, res: Response) => {
      const { showIds } = res.locals.query as z.infer<typeof ShowStatsQuery>;
      const result: Record<string, { sold: number; held: number; revenuePaise: number }> = {};
      for (const id of showIds) {
        result[id] = { sold: 0, held: 0, revenuePaise: 0 };
      }
      if (showIds.length === 0) {
        res.status(200).json(result);
        return;
      }

      const dbRes = await pool.query<{
        show_id: string;
        sold: string;
        held: string;
        revenue_paise: string;
      }>(
        `SELECT
           bs.show_id,
           COUNT(*) FILTER (WHERE b.status = 'CONFIRMED' AND bs.active)::text AS sold,
           COUNT(*) FILTER (WHERE b.status = 'PENDING' AND b.expires_at > now() AND bs.active)::text AS held,
           COALESCE(SUM(bs.price_paise) FILTER (WHERE b.status = 'CONFIRMED' AND bs.active), 0)::bigint::text AS revenue_paise
         FROM booking_seats bs
         JOIN bookings b ON b.id = bs.booking_id
         WHERE bs.show_id = ANY($1::uuid[])
         GROUP BY bs.show_id`,
        [showIds],
      );

      for (const row of dbRes.rows) {
        result[row.show_id] = {
          sold: Number(row.sold),
          held: Number(row.held),
          revenuePaise: Number(row.revenue_paise),
        };
      }

      res.status(200).json(result);
    },
  );

  router.get(
    '/admin/bookings',
    ...adminAuth,
    validate({ query: AdminBookingsQuery }),
    async (_req: Request, res: Response) => {
      const query = res.locals.query as z.infer<typeof AdminBookingsQuery>;
      const clauses: string[] = [`b.close_reason IS DISTINCT FROM 'DEMO_RESET'`];
      const params: unknown[] = [];

      if (query.status) {
        params.push(query.status);
        clauses.push(`b.status = $${params.length}`);
      }
      if (query.showId) {
        params.push(query.showId);
        clauses.push(`b.show_id = $${params.length}::uuid`);
      }
      if (query.q) {
        params.push(`${query.q}%`);
        clauses.push(`b.id::text ILIKE $${params.length}`);
      }
      const decoded = decodeCursor(query.cursor);
      if (decoded) {
        params.push(decoded.ts, decoded.id);
        clauses.push(
          `(b.created_at, b.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
        );
      }
      params.push(query.limit + 1);

      const dbRes = await pool.query<{
        id: string;
        show_id: string;
        status: string;
        total_paise: number;
        expires_at: Date;
        show_starts_at: Date;
        payment_id: string | null;
        close_reason: string | null;
        created_at: Date;
        updated_at: Date;
        seats: string[];
      }>(
        `SELECT
           b.id, b.show_id, b.status, b.total_paise, b.expires_at, b.show_starts_at,
           b.payment_id, b.close_reason, b.created_at, b.updated_at,
           COALESCE(
             (SELECT array_agg(bs.seat_code ORDER BY bs.seat_code ASC)
              FROM booking_seats bs WHERE bs.booking_id = b.id),
             ARRAY[]::text[]
           ) AS seats
         FROM bookings b
         WHERE ${clauses.join(' AND ')}
         ORDER BY b.created_at DESC, b.id DESC
         LIMIT $${params.length}`,
        params,
      );

      const hasMore = dbRes.rows.length > query.limit;
      const rows = hasMore ? dbRes.rows.slice(0, query.limit) : dbRes.rows;
      const last = rows[rows.length - 1];

      // Never return user emails in admin booking lists.
      res.status(200).json({
        items: rows.map((r) => ({
          id: r.id,
          showId: r.show_id,
          status: r.status,
          totalPaise: r.total_paise,
          seats: r.seats,
          paymentId: r.payment_id,
          closeReason: r.close_reason,
          expiresAt: r.expires_at.toISOString(),
          showStartsAt: r.show_starts_at.toISOString(),
          createdAt: r.created_at.toISOString(),
          updatedAt: r.updated_at.toISOString(),
        })),
        nextCursor: hasMore && last ? encodeCursor(last.created_at, last.id) : null,
      });
    },
  );

  // Internal endpoints for catalog cancel guard & payment reconciliation rule 4.
  router.get(
    '/internal/shows/:id/active-count',
    requireInternalToken(internalToken),
    validate({ params: IdParams }),
    async (req: Request, res: Response) => {
      const showId = String(req.params.id);
      const dbRes = await pool.query<{ confirmed: string; pending: string }>(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'CONFIRMED')::text AS confirmed,
           COUNT(*) FILTER (WHERE status = 'PENDING' AND expires_at > now())::text AS pending
         FROM bookings
         WHERE show_id = $1`,
        [showId],
      );
      res.status(200).json({
        confirmed: Number(dbRes.rows[0]?.confirmed ?? 0),
        pending: Number(dbRes.rows[0]?.pending ?? 0),
      });
    },
  );

  router.get(
    '/internal/bookings',
    requireInternalToken(internalToken),
    validate({ query: InternalBookingsQuery }),
    async (_req: Request, res: Response) => {
      const query = res.locals.query as z.infer<typeof InternalBookingsQuery>;
      const clauses: string[] = [`close_reason IS DISTINCT FROM 'DEMO_RESET'`];
      const params: unknown[] = [];

      if (query.status) {
        params.push(query.status);
        clauses.push(`status = $${params.length}`);
      }
      if (query.updatedSince) {
        params.push(new Date(query.updatedSince));
        clauses.push(`updated_at >= $${params.length}::timestamptz`);
      }
      const decoded = decodeCursor(query.cursor);
      if (decoded) {
        params.push(decoded.ts, decoded.id);
        clauses.push(
          `(updated_at, id) > ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
        );
      }
      params.push(query.limit + 1);

      const dbRes = await pool.query<{
        id: string;
        status: string;
        updated_at: Date;
      }>(
        `SELECT id, status, updated_at
         FROM bookings
         WHERE ${clauses.join(' AND ')}
         ORDER BY updated_at ASC, id ASC
         LIMIT $${params.length}`,
        params,
      );

      const hasMore = dbRes.rows.length > query.limit;
      const rows = hasMore ? dbRes.rows.slice(0, query.limit) : dbRes.rows;
      const last = rows[rows.length - 1];

      res.status(200).json({
        items: rows.map((r) => ({
          id: r.id,
          status: r.status,
          updatedAt: r.updated_at.toISOString(),
        })),
        nextCursor: hasMore && last ? encodeCursor(last.updated_at, last.id) : null,
      });
    },
  );

  return router;
}
