import type {
  Availability,
  AvailabilityStatus,
  BookingDto,
  BookingSeatDto,
  BookingStatus,
  HoldResponse,
  MyBookingItem,
  MyBookingsFilter,
  MyBookingsPage,
  SeatMap,
} from '@cinebook/contracts/booking';
import type { InternalShowDetail } from '@cinebook/contracts/catalog';
import { isUniqueViolation, withTransaction, type Pool } from '@cinebook/db';
import { badRequest, conflict, notFound, type AuthContext } from '@cinebook/http';
import type { RedisClient } from '@cinebook/redis';
import { uuidv7 } from 'uuidv7';
import type { CatalogClient } from '../catalog/client.js';
import type { SeatLockManager } from '../locks/seat-locks.js';
import type { BookingMetrics } from '../metrics/index.js';
import { insertOutboxEvent } from './transitions.js';

const SEAT_CODE_PARTS = /^([A-Z]{1,2})([0-9]{1,2})$/;
const AVAILABILITY_CACHE_TTL_SEC = 5;

export function normalizeAndSortSeats(seats: string[]): string[] {
  const unique = Array.from(new Set(seats.map((s) => s.trim().toUpperCase())));
  unique.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return unique;
}

export function resolveSeatsFromShow(
  show: InternalShowDetail,
  seatCodes: string[],
): { valid: BookingSeatDto[]; invalid: string[] } {
  const { layout } = show.screen;
  const rowSet = new Set(layout.rows);
  const blockedSet = new Set(layout.blocked.map((s) => s.toUpperCase()));
  const tierByRow = new Map<string, { name: string; pricePaise: number }>();

  for (const tier of show.tiers) {
    for (const row of tier.rows) {
      tierByRow.set(row, { name: tier.name, pricePaise: tier.pricePaise });
    }
  }

  const valid: BookingSeatDto[] = [];
  const invalid: string[] = [];

  for (const code of seatCodes) {
    const match = SEAT_CODE_PARTS.exec(code);
    if (!match) {
      invalid.push(code);
      continue;
    }
    const row = match[1]!;
    const num = Number(match[2]);
    if (!rowSet.has(row) || num < 1 || num > layout.seatsPerRow || blockedSet.has(code)) {
      invalid.push(code);
      continue;
    }
    const tier = tierByRow.get(row);
    if (!tier) {
      invalid.push(code);
      continue;
    }
    valid.push({ code, tier: tier.name, pricePaise: tier.pricePaise });
  }

  return { valid, invalid };
}

export function computeAvailability(
  capacity: number,
  takenCount: number,
): {
  status: AvailabilityStatus;
  seatsLeft: number;
} {
  const seatsLeft = Math.max(0, capacity - takenCount);
  if (seatsLeft === 0) {
    return { status: 'SOLD_OUT', seatsLeft: 0 };
  }
  const ratio = capacity > 0 ? takenCount / capacity : 1;
  if (ratio >= 0.7) {
    return { status: 'FILLING_FAST', seatsLeft };
  }
  return { status: 'AVAILABLE', seatsLeft };
}

function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ c: createdAt.toISOString(), id }), 'utf8').toString(
    'base64url',
  );
}

function decodeCursor(raw?: string): { createdAt: Date; id: string } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as {
      c?: string;
      id?: string;
    };
    if (typeof parsed.c !== 'string' || typeof parsed.id !== 'string') return null;
    const d = new Date(parsed.c);
    if (Number.isNaN(d.getTime())) return null;
    return { createdAt: d, id: parsed.id };
  } catch {
    return null;
  }
}

interface BookingRow {
  id: string;
  user_id: string;
  show_id: string;
  show_starts_at: Date;
  status: BookingStatus;
  total_paise: number;
  expires_at: Date;
  payment_id: string | null;
  close_reason: string | null;
  created_at: Date;
}

interface SeatRow {
  booking_id: string;
  seat_code: string;
  tier: string;
  price_paise: number;
}

function toBookingDto(row: BookingRow, seats: SeatRow[]): BookingDto {
  return {
    id: row.id,
    showId: row.show_id,
    status: row.status,
    seats: seats
      .sort((a, b) => (a.seat_code < b.seat_code ? -1 : a.seat_code > b.seat_code ? 1 : 0))
      .map((s) => ({ code: s.seat_code, tier: s.tier, pricePaise: s.price_paise })),
    totalPaise: row.total_paise,
    expiresAt: row.expires_at.toISOString(),
    showStartsAt: row.show_starts_at.toISOString(),
    closeReason: row.close_reason,
    paymentId: row.payment_id,
    createdAt: row.created_at.toISOString(),
  };
}

export interface BookingServiceHooks {
  /** Optional test hook invoked inside the hold transaction after inserts and before COMMIT. */
  beforeHoldCommit?: (info: {
    bookingId: string;
    userId: string;
    showId: string;
  }) => Promise<void> | void;
}

export interface BookingService {
  hold(params: { userId: string; showId: string; seats: string[] }): Promise<HoldResponse>;
  release(bookingId: string, userId: string): Promise<void>;
  getSeatMap(showId: string, userId?: string): Promise<SeatMap>;
  getAvailability(showIds: string[]): Promise<Availability>;
  getBookingById(bookingId: string, auth: AuthContext): Promise<BookingDto>;
  getMyBookings(params: {
    userId: string;
    status?: MyBookingsFilter;
    cursor?: string;
    limit: number;
  }): Promise<MyBookingsPage>;
}

export function createBookingService(options: {
  pool: Pool;
  redis: RedisClient;
  catalogClient: CatalogClient;
  seatLocks: SeatLockManager;
  metrics: BookingMetrics;
  holdTtlSec: number;
  maxSeatsPerBooking: number;
  bookingCutoffMin: number;
  hooks?: BookingServiceHooks;
}): BookingService {
  const {
    pool,
    redis,
    catalogClient,
    seatLocks,
    metrics,
    holdTtlSec,
    maxSeatsPerBooking,
    bookingCutoffMin,
    hooks,
  } = options;

  return {
    async hold({ userId, showId, seats }) {
      const sortedSeats = normalizeAndSortSeats(seats);
      if (sortedSeats.length === 0 || sortedSeats.length > maxSeatsPerBooking) {
        throw badRequest(
          'INVALID_SEAT',
          `You can hold between 1 and ${maxSeatsPerBooking} seats per booking`,
          { count: sortedSeats.length, max: maxSeatsPerBooking },
        );
      }

      const show = await catalogClient.getShow(showId);
      if (!show) {
        throw notFound('SHOW_NOT_FOUND', 'Show not found');
      }
      if (show.status !== 'SCHEDULED') {
        throw conflict('BOOKING_CLOSED', 'This show is no longer open for booking');
      }

      const cutoffMs = new Date(show.startsAt).getTime() - bookingCutoffMin * 60_000;
      if (Date.now() >= cutoffMs) {
        throw conflict(
          'BOOKING_CLOSED',
          `Booking closes ${bookingCutoffMin} minutes before show start`,
        );
      }

      const { valid, invalid } = resolveSeatsFromShow(show, sortedSeats);
      if (invalid.length > 0) {
        throw badRequest('INVALID_SEAT', 'One or more seats are invalid or blocked', {
          seats: invalid,
        });
      }

      const totalPaise = valid.reduce((sum, s) => sum + s.pricePaise, 0);
      const bookingId = uuidv7();
      const ttlMs = holdTtlSec * 1000;

      // Redis fast path: atomic Lua lock using bookingId as the lock value.
      const lockResult = await seatLocks.acquire(showId, sortedSeats, bookingId, ttlMs);
      if (lockResult.status === 'taken') {
        metrics.inc('holds_conflict');
        metrics.inc('redis_conflicts');
        metrics.incConflictBucket();
        throw conflict('SEAT_TAKEN', 'One or more selected seats are already taken', {
          seats: lockResult.seats,
        });
      }
      if (lockResult.status === 'bypassed') {
        metrics.inc('redis_bypassed');
      }

      try {
        const result = await withTransaction(
          pool,
          async (client) => {
            // Lazy expiry: expire stale PENDING holds touching requested seats in sorted seat-code order.
            const expiredRows = await client.query<{
              seat_id: string;
              booking_id: string;
              user_id: string;
              seat_code: string;
            }>(
              `SELECT bs.id AS seat_id, b.id AS booking_id, b.user_id, bs.seat_code
               FROM booking_seats bs
               JOIN bookings b ON b.id = bs.booking_id
               WHERE bs.show_id = $1
                 AND bs.seat_code = ANY($2::text[])
                 AND bs.active
                 AND b.status = 'PENDING'
                 AND b.expires_at < now()
               ORDER BY bs.seat_code ASC
               FOR UPDATE OF bs, b`,
              [showId, sortedSeats],
            );

            if (expiredRows.rows.length > 0) {
              const expiredBookingIds = Array.from(
                new Set(expiredRows.rows.map((r) => r.booking_id)),
              );
              for (const expId of expiredBookingIds) {
                const expSeatsRes = await client.query<{ seat_code: string }>(
                  `SELECT seat_code
                   FROM booking_seats
                   WHERE booking_id = $1 AND active
                   ORDER BY seat_code ASC
                   FOR UPDATE`,
                  [expId],
                );
                const expSeats = expSeatsRes.rows.map((r) => r.seat_code);
                const ownerUserId = expiredRows.rows.find((r) => r.booking_id === expId)!.user_id;

                await client.query(
                  'UPDATE booking_seats SET active = false WHERE booking_id = $1',
                  [expId],
                );
                await client.query(
                  `UPDATE bookings
                   SET status = 'EXPIRED', close_reason = 'HOLD_EXPIRED', version = version + 1, updated_at = now()
                   WHERE id = $1 AND status = 'PENDING'`,
                  [expId],
                );
                await insertOutboxEvent(client, 'booking.expired', expId, {
                  bookingId: expId,
                  showId,
                  userId: ownerUserId,
                  seats: expSeats,
                  reason: 'HOLD_EXPIRED',
                });
              }
            }

            const bookingRes = await client.query<BookingRow & { server_now: Date }>(
              `INSERT INTO bookings (id, user_id, show_id, show_starts_at, status, total_paise, expires_at)
               VALUES ($1, $2, $3, $4, 'PENDING', $5, now() + ($6::int * interval '1 second'))
               RETURNING id, user_id, show_id, show_starts_at, status, total_paise, expires_at,
                         payment_id, close_reason, created_at, now() AS server_now`,
              [bookingId, userId, showId, new Date(show.startsAt), totalPaise, holdTtlSec],
            );
            const bookingRow = bookingRes.rows[0]!;

            for (const seat of valid) {
              await client.query(
                `INSERT INTO booking_seats (id, booking_id, show_id, seat_code, tier, price_paise, active)
                 VALUES ($1, $2, $3, $4, $5, $6, true)`,
                [uuidv7(), bookingId, showId, seat.code, seat.tier, seat.pricePaise],
              );
            }

            await insertOutboxEvent(client, 'booking.held', bookingId, {
              bookingId,
              showId,
              userId,
              seats: sortedSeats,
              expiresAt: bookingRow.expires_at.toISOString(),
              totalPaise,
            });

            if (hooks?.beforeHoldCommit) {
              await hooks.beforeHoldCommit({ bookingId, userId, showId });
            }

            return {
              booking: toBookingDto(
                bookingRow,
                valid.map((s) => ({
                  booking_id: bookingId,
                  seat_code: s.code,
                  tier: s.tier,
                  price_paise: s.pricePaise,
                })),
              ),
              serverNow: bookingRow.server_now.toISOString(),
            };
          },
          { isolation: 'read committed', retries: 3 },
        );

        metrics.inc('holds_ok');
        return result;
      } catch (err) {
        await seatLocks.release(showId, sortedSeats, bookingId);

        if (isUniqueViolation(err, 'uq_active_seat')) {
          metrics.inc('holds_conflict');
          metrics.inc('db_conflicts');
          metrics.incConflictBucket();
          const takenRes = await pool.query<{ seat_code: string }>(
            `SELECT bs.seat_code
             FROM booking_seats bs
             JOIN bookings b ON b.id = bs.booking_id
             WHERE bs.show_id = $1
               AND bs.seat_code = ANY($2::text[])
               AND bs.active
               AND (b.status = 'CONFIRMED' OR (b.status = 'PENDING' AND b.expires_at > now()))
             ORDER BY bs.seat_code ASC`,
            [showId, sortedSeats],
          );
          const takenSeats = takenRes.rows.map((r) => r.seat_code);
          throw conflict('SEAT_TAKEN', 'One or more selected seats are already taken', {
            seats: takenSeats.length > 0 ? takenSeats : sortedSeats,
          });
        }

        if (isUniqueViolation(err, 'uq_one_pending_per_user_show')) {
          metrics.inc('holds_conflict');
          metrics.inc('db_conflicts');
          metrics.incConflictBucket();
          const existingRes = await pool.query<{ id: string }>(
            `SELECT id FROM bookings WHERE user_id = $1 AND show_id = $2 AND status = 'PENDING' LIMIT 1`,
            [userId, showId],
          );
          throw conflict('ACTIVE_HOLD_EXISTS', 'You already have an active hold for this show', {
            bookingId: existingRes.rows[0]?.id,
          });
        }

        throw err;
      }
    },

    async release(bookingId, userId) {
      let toRelease: { showId: string; seats: string[] } | null = null;
      await withTransaction(pool, async (client) => {
        const res = await client.query<{
          id: string;
          user_id: string;
          show_id: string;
          status: BookingStatus;
        }>(
          `SELECT id, user_id, show_id, status
           FROM bookings
           WHERE id = $1
           FOR UPDATE`,
          [bookingId],
        );
        const row = res.rows[0];
        if (!row || row.user_id !== userId) {
          throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
        }
        if (row.status !== 'PENDING') {
          throw conflict('INVALID_STATE', `Cannot release a booking in status ${row.status}`);
        }

        const seatsRes = await client.query<{ seat_code: string }>(
          `SELECT seat_code
           FROM booking_seats
           WHERE booking_id = $1
           ORDER BY seat_code ASC
           FOR UPDATE`,
          [bookingId],
        );
        const seats = seatsRes.rows.map((r) => r.seat_code);

        await client.query('UPDATE booking_seats SET active = false WHERE booking_id = $1', [
          bookingId,
        ]);
        await client.query(
          `UPDATE bookings
           SET status = 'CANCELLED', close_reason = 'RELEASED_BY_USER', version = version + 1, updated_at = now()
           WHERE id = $1 AND status = 'PENDING'`,
          [bookingId],
        );
        await insertOutboxEvent(client, 'booking.released', bookingId, {
          bookingId,
          showId: row.show_id,
          userId: row.user_id,
          seats,
          reason: 'RELEASED_BY_USER',
        });
        toRelease = { showId: row.show_id, seats };
      });

      if (toRelease) {
        await seatLocks.release(
          (toRelease as { showId: string; seats: string[] }).showId,
          (toRelease as { showId: string; seats: string[] }).seats,
          bookingId,
        );
      }
    },

    async getSeatMap(showId, userId) {
      const res = await pool.query<{
        seat_code: string;
        status: BookingStatus;
        user_id: string;
        server_now: Date;
      }>(
        `SELECT bs.seat_code, b.status, b.user_id, now() AS server_now
         FROM booking_seats bs
         JOIN bookings b ON b.id = bs.booking_id
         WHERE bs.show_id = $1
           AND bs.active
           AND (b.status = 'CONFIRMED' OR (b.status = 'PENDING' AND b.expires_at > now()))
         ORDER BY bs.seat_code ASC`,
        [showId],
      );

      const booked: string[] = [];
      const held: string[] = [];
      const mine: string[] = [];
      let serverNow = new Date();

      for (const row of res.rows) {
        serverNow = row.server_now;
        if (row.status === 'CONFIRMED') {
          booked.push(row.seat_code);
        } else if (userId && row.user_id === userId) {
          mine.push(row.seat_code);
        } else {
          held.push(row.seat_code);
        }
      }

      return {
        showId,
        booked,
        held,
        mine,
        serverNow: serverNow.toISOString(),
      };
    },

    async getAvailability(showIds) {
      const uniqueIds = Array.from(new Set(showIds));
      const result: Availability = {};
      if (uniqueIds.length === 0) return result;

      let missing = uniqueIds;
      try {
        const cached = await redis.mget(...uniqueIds.map((id) => `avail:${id}`));
        missing = [];
        for (let i = 0; i < uniqueIds.length; i++) {
          const raw = cached[i];
          const id = uniqueIds[i]!;
          if (raw) {
            result[id] = JSON.parse(raw) as Availability[string];
          } else {
            missing.push(id);
          }
        }
      } catch {
        // Redis unavailable — compute all from Postgres + catalog.
      }

      if (missing.length === 0) return result;

      const [showsMap, countsRes] = await Promise.all([
        catalogClient.getShowsBatch(missing),
        pool.query<{ show_id: string; taken: string }>(
          `SELECT bs.show_id, COUNT(*)::text AS taken
           FROM booking_seats bs
           JOIN bookings b ON b.id = bs.booking_id
           WHERE bs.show_id = ANY($1::uuid[])
             AND bs.active
             AND (b.status = 'CONFIRMED' OR (b.status = 'PENDING' AND b.expires_at > now()))
           GROUP BY bs.show_id`,
          [missing],
        ),
      ]);

      const takenByShow = new Map<string, number>();
      for (const r of countsRes.rows) {
        takenByShow.set(r.show_id, Number(r.taken));
      }

      const toCache: Array<[string, string]> = [];
      for (const id of missing) {
        const show = showsMap.get(id);
        if (!show) continue;
        const item = computeAvailability(show.screen.capacity, takenByShow.get(id) ?? 0);
        result[id] = item;
        toCache.push([`avail:${id}`, JSON.stringify(item)]);
      }

      if (toCache.length > 0) {
        try {
          const pipeline = redis.multi();
          for (const [k, v] of toCache) {
            pipeline.set(k, v, 'EX', AVAILABILITY_CACHE_TTL_SEC);
          }
          void pipeline.exec().catch(() => undefined);
        } catch {
          // Ignore cache write errors.
        }
      }

      return result;
    },

    async getBookingById(bookingId, auth) {
      const res = await pool.query<BookingRow>(
        `SELECT id, user_id, show_id, show_starts_at, status, total_paise, expires_at,
                payment_id, close_reason, created_at
         FROM bookings
         WHERE id = $1`,
        [bookingId],
      );
      const row = res.rows[0];
      if (!row || (auth.role !== 'ADMIN' && row.user_id !== auth.userId)) {
        throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
      }

      const seatsRes = await pool.query<SeatRow>(
        `SELECT booking_id, seat_code, tier, price_paise
         FROM booking_seats
         WHERE booking_id = $1
         ORDER BY seat_code ASC`,
        [bookingId],
      );

      return toBookingDto(row, seatsRes.rows);
    },

    async getMyBookings({ userId, status, cursor, limit }) {
      const clauses: string[] = ['user_id = $1'];
      const params: unknown[] = [userId];

      if (status === 'upcoming') {
        clauses.push(`status IN ('PENDING', 'CONFIRMED') AND show_starts_at >= now()`);
      } else if (status === 'past') {
        clauses.push(`status = 'CONFIRMED' AND show_starts_at < now()`);
      } else if (status === 'cancelled') {
        clauses.push(`status IN ('CANCELLED', 'FAILED', 'EXPIRED')`);
      }

      const decoded = decodeCursor(cursor);
      if (decoded) {
        params.push(decoded.createdAt, decoded.id);
        clauses.push(
          `(created_at, id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
        );
      }

      params.push(limit + 1);
      const bookingRes = await pool.query<BookingRow>(
        `SELECT id, user_id, show_id, show_starts_at, status, total_paise, expires_at,
                payment_id, close_reason, created_at
         FROM bookings
         WHERE ${clauses.join(' AND ')}
         ORDER BY created_at DESC, id DESC
         LIMIT $${params.length}`,
        params,
      );

      const hasMore = bookingRes.rows.length > limit;
      const pageRows = hasMore ? bookingRes.rows.slice(0, limit) : bookingRes.rows;

      if (pageRows.length === 0) {
        return { items: [], nextCursor: null };
      }

      const bookingIds = pageRows.map((r) => r.id);
      const showIds = pageRows.map((r) => r.show_id);

      const [seatsRes, showsMap] = await Promise.all([
        pool.query<SeatRow>(
          `SELECT booking_id, seat_code, tier, price_paise
           FROM booking_seats
           WHERE booking_id = ANY($1::uuid[])
           ORDER BY seat_code ASC`,
          [bookingIds],
        ),
        catalogClient.getShowsBatch(showIds),
      ]);

      const seatsByBooking = new Map<string, SeatRow[]>();
      for (const s of seatsRes.rows) {
        let list = seatsByBooking.get(s.booking_id);
        if (!list) {
          list = [];
          seatsByBooking.set(s.booking_id, list);
        }
        list.push(s);
      }

      const items: MyBookingItem[] = pageRows.map((row) => {
        const show = showsMap.get(row.show_id);
        return {
          ...toBookingDto(row, seatsByBooking.get(row.id) ?? []),
          movieTitle: show?.movie.title ?? null,
          theaterName: show?.theater.name ?? null,
        };
      });

      const lastRow = pageRows[pageRows.length - 1]!;
      return {
        items,
        nextCursor: hasMore ? encodeCursor(lastRow.created_at, lastRow.id) : null,
      };
    },
  };
}
