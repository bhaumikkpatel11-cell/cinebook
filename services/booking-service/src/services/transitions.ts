import type { BookingStatus, TransitionOutcome } from '@cinebook/contracts/booking';
import { withTransaction, type Pool, type PoolClient } from '@cinebook/db';
import { conflict, notFound } from '@cinebook/http';
import { uuidv7 } from 'uuidv7';
import type { SeatLockManager } from '../locks/seat-locks.js';

interface LockedBookingRow {
  id: string;
  user_id: string;
  show_id: string;
  show_starts_at: Date;
  status: BookingStatus;
  total_paise: number;
  expires_at: Date;
  payment_id: string | null;
  version: number;
}

export async function insertOutboxEvent(
  client: PoolClient,
  type: string,
  aggregateId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const eventId = uuidv7();
  const envelope = {
    eventId,
    type,
    occurredAt: new Date().toISOString(),
    aggregateId,
    version: 1,
    payload,
  };
  await client.query(
    `INSERT INTO outbox (id, aggregate_id, type, payload)
     VALUES ($1, $2, $3, $4::jsonb)`,
    [eventId, aggregateId, type, JSON.stringify(envelope)],
  );
}

async function lockSeatCodes(client: PoolClient, bookingId: string): Promise<string[]> {
  const res = await client.query<{ seat_code: string }>(
    `SELECT seat_code
     FROM booking_seats
     WHERE booking_id = $1
     ORDER BY seat_code ASC
     FOR UPDATE`,
    [bookingId],
  );
  return res.rows.map((r) => r.seat_code);
}

export interface BookingTransitions {
  confirm(bookingId: string, paymentId: string): Promise<TransitionOutcome>;
  fail(bookingId: string, reason: string): Promise<TransitionOutcome>;
  expire(bookingId: string): Promise<TransitionOutcome>;
  cancelConfirmed(bookingId: string, userId: string): Promise<TransitionOutcome>;
}

export function createBookingTransitions(options: {
  pool: Pool;
  seatLocks: SeatLockManager;
  cancelWindowMin: number;
}): BookingTransitions {
  const { pool, seatLocks, cancelWindowMin } = options;

  return {
    async confirm(bookingId, paymentId) {
      let toRelease: { showId: string; seats: string[] } | null = null;
      const outcome = await withTransaction<TransitionOutcome>(pool, async (client) => {
        const res = await client.query<LockedBookingRow & { not_expired: boolean }>(
          `SELECT id, user_id, show_id, show_starts_at, status, total_paise, expires_at, payment_id, version,
                  (expires_at > now()) AS not_expired
           FROM bookings
           WHERE id = $1
           FOR UPDATE`,
          [bookingId],
        );
        const row = res.rows[0];
        if (!row) {
          return { outcome: 'NOT_FOUND' as const };
        }

        if (row.status === 'CONFIRMED') {
          if (row.payment_id === paymentId) {
            return { outcome: 'ALREADY_CONFIRMED' as const };
          }
          await insertOutboxEvent(client, 'booking.late_payment', bookingId, {
            bookingId,
            paymentId,
            showId: row.show_id,
            userId: row.user_id,
            reason: 'ALREADY_CONFIRMED_WITH_OTHER_PAYMENT',
          });
          return { outcome: 'LATE' as const, status: row.status };
        }

        if (row.status === 'PENDING' && !row.not_expired) {
          const seats = await lockSeatCodes(client, bookingId);
          await client.query('UPDATE booking_seats SET active = false WHERE booking_id = $1', [
            bookingId,
          ]);
          await client.query(
            `UPDATE bookings
             SET status = 'EXPIRED', close_reason = 'HOLD_EXPIRED', version = version + 1, updated_at = now()
             WHERE id = $1 AND status = 'PENDING'`,
            [bookingId],
          );
          await insertOutboxEvent(client, 'booking.expired', bookingId, {
            bookingId,
            showId: row.show_id,
            userId: row.user_id,
            seats,
            reason: 'HOLD_EXPIRED',
          });
          await insertOutboxEvent(client, 'booking.late_payment', bookingId, {
            bookingId,
            paymentId,
            showId: row.show_id,
            userId: row.user_id,
            reason: 'HOLD_EXPIRED',
          });
          toRelease = { showId: row.show_id, seats };
          return { outcome: 'LATE' as const, status: 'EXPIRED' as const };
        }

        if (row.status !== 'PENDING') {
          await insertOutboxEvent(client, 'booking.late_payment', bookingId, {
            bookingId,
            paymentId,
            showId: row.show_id,
            userId: row.user_id,
            reason: `BOOKING_${row.status}`,
          });
          return { outcome: 'LATE' as const, status: row.status };
        }

        const seats = await lockSeatCodes(client, bookingId);
        await client.query(
          `UPDATE bookings
           SET status = 'CONFIRMED', payment_id = $2, version = version + 1, updated_at = now()
           WHERE id = $1 AND status = 'PENDING'`,
          [bookingId, paymentId],
        );
        await insertOutboxEvent(client, 'booking.confirmed', bookingId, {
          bookingId,
          showId: row.show_id,
          userId: row.user_id,
          paymentId,
          seats,
          totalPaise: row.total_paise,
        });

        return { outcome: 'CONFIRMED' as const };
      });

      if (toRelease) {
        await seatLocks.release(
          (toRelease as { showId: string; seats: string[] }).showId,
          (toRelease as { showId: string; seats: string[] }).seats,
          bookingId,
        );
      }
      return outcome;
    },

    async fail(bookingId, reason) {
      let toRelease: { showId: string; seats: string[] } | null = null;
      const outcome = await withTransaction<TransitionOutcome>(pool, async (client) => {
        const res = await client.query<LockedBookingRow>(
          `SELECT id, user_id, show_id, show_starts_at, status, total_paise, expires_at, payment_id, version
           FROM bookings
           WHERE id = $1
           FOR UPDATE`,
          [bookingId],
        );
        const row = res.rows[0];
        if (!row) return { outcome: 'NOT_FOUND' };
        if (row.status !== 'PENDING') return { outcome: 'NOOP', status: row.status };

        const seats = await lockSeatCodes(client, bookingId);
        await client.query('UPDATE booking_seats SET active = false WHERE booking_id = $1', [
          bookingId,
        ]);
        await client.query(
          `UPDATE bookings
           SET status = 'FAILED', close_reason = $2, version = version + 1, updated_at = now()
           WHERE id = $1 AND status = 'PENDING'`,
          [bookingId, reason],
        );
        await insertOutboxEvent(client, 'booking.failed', bookingId, {
          bookingId,
          showId: row.show_id,
          userId: row.user_id,
          seats,
          reason,
        });
        toRelease = { showId: row.show_id, seats };
        return { outcome: 'FAILED' };
      });

      if (toRelease) {
        await seatLocks.release(
          (toRelease as { showId: string; seats: string[] }).showId,
          (toRelease as { showId: string; seats: string[] }).seats,
          bookingId,
        );
      }
      return outcome;
    },

    async expire(bookingId) {
      let toRelease: { showId: string; seats: string[] } | null = null;
      const outcome = await withTransaction<TransitionOutcome>(pool, async (client) => {
        const res = await client.query<LockedBookingRow & { is_expired: boolean }>(
          `SELECT id, user_id, show_id, show_starts_at, status, total_paise, expires_at, payment_id, version,
                  (expires_at <= now()) AS is_expired
           FROM bookings
           WHERE id = $1
           FOR UPDATE`,
          [bookingId],
        );
        const row = res.rows[0];
        if (!row) return { outcome: 'NOT_FOUND' };
        if (row.status !== 'PENDING' || !row.is_expired) {
          return { outcome: 'NOOP', status: row.status };
        }

        const seats = await lockSeatCodes(client, bookingId);
        await client.query('UPDATE booking_seats SET active = false WHERE booking_id = $1', [
          bookingId,
        ]);
        await client.query(
          `UPDATE bookings
           SET status = 'EXPIRED', close_reason = 'HOLD_EXPIRED', version = version + 1, updated_at = now()
           WHERE id = $1 AND status = 'PENDING'`,
          [bookingId],
        );
        await insertOutboxEvent(client, 'booking.expired', bookingId, {
          bookingId,
          showId: row.show_id,
          userId: row.user_id,
          seats,
          reason: 'HOLD_EXPIRED',
        });
        toRelease = { showId: row.show_id, seats };
        return { outcome: 'EXPIRED' };
      });

      if (toRelease) {
        await seatLocks.release(
          (toRelease as { showId: string; seats: string[] }).showId,
          (toRelease as { showId: string; seats: string[] }).seats,
          bookingId,
        );
      }
      return outcome;
    },

    async cancelConfirmed(bookingId, userId) {
      let toRelease: { showId: string; seats: string[] } | null = null;
      const outcome = await withTransaction<TransitionOutcome>(pool, async (client) => {
        const res = await client.query<LockedBookingRow & { within_window: boolean }>(
          `SELECT id, user_id, show_id, show_starts_at, status, total_paise, expires_at, payment_id, version,
                  (now() < show_starts_at - ($2::int * interval '1 minute')) AS within_window
           FROM bookings
           WHERE id = $1
           FOR UPDATE`,
          [bookingId, cancelWindowMin],
        );
        const row = res.rows[0];
        if (!row || row.user_id !== userId) {
          throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
        }
        if (row.status !== 'CONFIRMED') {
          throw conflict('INVALID_STATE', `Cannot cancel a booking in status ${row.status}`);
        }
        if (!row.within_window) {
          throw conflict(
            'CANCEL_WINDOW_CLOSED',
            `Cancellation closes ${cancelWindowMin} minutes before show start`,
          );
        }

        const seats = await lockSeatCodes(client, bookingId);
        await client.query('UPDATE booking_seats SET active = false WHERE booking_id = $1', [
          bookingId,
        ]);
        await client.query(
          `UPDATE bookings
           SET status = 'CANCELLED', close_reason = 'CANCELLED_BY_USER', version = version + 1, updated_at = now()
           WHERE id = $1 AND status = 'CONFIRMED'`,
          [bookingId],
        );
        await insertOutboxEvent(client, 'booking.cancelled', bookingId, {
          bookingId,
          showId: row.show_id,
          userId: row.user_id,
          paymentId: row.payment_id,
          seats,
          totalPaise: row.total_paise,
          reason: 'CANCELLED_BY_USER',
        });
        toRelease = { showId: row.show_id, seats };
        return { outcome: 'CANCELLED' };
      });

      if (toRelease) {
        await seatLocks.release(
          (toRelease as { showId: string; seats: string[] }).showId,
          (toRelease as { showId: string; seats: string[] }).seats,
          bookingId,
        );
      }
      return outcome;
    },
  };
}
