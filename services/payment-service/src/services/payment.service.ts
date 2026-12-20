import type {
  PaymentDto,
  PaymentScenario,
  PaymentStatus,
  ProviderWebhookEvent,
} from '@cinebook/contracts/payment';
import { withTransaction, type Pool, type PoolClient } from '@cinebook/db';
import { AppError, conflict, notFound } from '@cinebook/http';
import { uuidv7 } from 'uuidv7';
import type { ProviderClient } from '../provider/client.js';

interface PaymentRow {
  id: string;
  booking_id: string;
  user_id: string;
  amount_paise: number;
  currency: string;
  status: PaymentStatus;
  scenario: PaymentScenario;
  provider_ref: string | null;
  refund_ref: string | null;
  failure_reason: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

interface InternalBookingDto {
  id: string;
  userId: string;
  showId: string;
  status: string;
  totalPaise: number;
  expiresAt: string;
  showStartsAt: string;
}

function toPaymentDto(row: PaymentRow): PaymentDto {
  return {
    id: row.id,
    bookingId: row.booking_id,
    userId: row.user_id,
    amountPaise: row.amount_paise,
    currency: row.currency,
    status: row.status,
    scenario: row.scenario,
    providerRef: row.provider_ref,
    refundRef: row.refund_ref,
    failureReason: row.failure_reason,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function insertPaymentOutbox(
  client: PoolClient,
  type: 'payment.succeeded' | 'payment.failed' | 'payment.refunded',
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

function isUniqueViolation(err: unknown, constraint?: string): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const pgErr = err as { code?: string; constraint?: string };
  if (pgErr.code !== '23505') return false;
  return constraint ? pgErr.constraint === constraint : true;
}

export interface PaymentService {
  createPayment(input: {
    userId: string;
    bookingId: string;
    scenario: PaymentScenario;
  }): Promise<{ payment: PaymentDto }>;
  getById(paymentId: string, userId: string): Promise<PaymentDto>;
  listByUserAndBooking(userId: string, bookingId?: string): Promise<{ items: PaymentDto[] }>;
  getLatestByBookingInternal(bookingId: string): Promise<PaymentDto | null>;
  handleWebhook(event: ProviderWebhookEvent): Promise<{ duplicate: boolean; ignored?: boolean }>;
  initiateRefundForBooking(bookingId: string): Promise<void>;
}

export function createPaymentService(options: {
  pool: Pool;
  providerClient: ProviderClient;
  bookingUrl: string;
  internalToken: string;
  selfWebhookUrl: string;
}): PaymentService {
  const { pool, providerClient, bookingUrl, internalToken, selfWebhookUrl } = options;
  const bookingBase = bookingUrl.replace(/\/+$/, '');

  async function fetchBookingInternal(bookingId: string): Promise<InternalBookingDto | null> {
    const res = await fetch(`${bookingBase}/internal/bookings/${bookingId}`, {
      method: 'GET',
      headers: {
        'x-internal-token': internalToken,
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(3000),
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new AppError(503, 'BOOKING_UNAVAILABLE', `Unable to fetch booking (${res.status})`);
    }
    return (await res.json()) as InternalBookingDto;
  }

  return {
    async createPayment({ userId, bookingId, scenario }) {
      // 1. Fetch booking outside any DB transaction.
      const booking = await fetchBookingInternal(bookingId);
      if (!booking || booking.userId !== userId) {
        throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
      }
      if (booking.status !== 'PENDING' || new Date(booking.expiresAt).getTime() <= Date.now()) {
        throw conflict('BOOKING_NOT_PAYABLE', `Booking cannot be paid in status ${booking.status}`);
      }

      // 2. Insert CREATED payment row inside a short transaction.
      const paymentId = uuidv7();
      try {
        await withTransaction(pool, async (client) => {
          await client.query(
            `INSERT INTO payments (id, booking_id, user_id, amount_paise, currency, status, scenario)
             VALUES ($1, $2, $3, $4, 'INR', 'CREATED', $5)`,
            [paymentId, bookingId, userId, booking.totalPaise, scenario],
          );
        });
      } catch (err) {
        if (isUniqueViolation(err, 'uq_one_live_payment_per_booking')) {
          const existing = await pool.query<{ id: string }>(
            `SELECT id FROM payments WHERE booking_id = $1 AND status <> 'FAILED' LIMIT 1`,
            [bookingId],
          );
          throw conflict('PAYMENT_EXISTS', 'A live payment already exists for this booking', {
            paymentId: existing.rows[0]?.id,
          });
        }
        throw err;
      }

      // 3. Call mock provider outside the DB transaction.
      let intentId: string;
      try {
        const intent = await providerClient.createIntent({
          idempotencyKey: paymentId,
          reference: paymentId,
          amountPaise: booking.totalPaise,
          scenario,
          webhookUrl: selfWebhookUrl,
        });
        intentId = intent.id;
      } catch {
        await pool.query(
          `UPDATE payments
           SET status = 'FAILED', failure_reason = 'PROVIDER_UNAVAILABLE',
               version = version + 1, updated_at = now()
           WHERE id = $1 AND status = 'CREATED'`,
          [paymentId],
        );
        throw new AppError(
          502,
          'PROVIDER_UNAVAILABLE',
          'Payment provider is unavailable; please retry with a new Idempotency-Key',
        );
      }

      const updated = await pool.query<PaymentRow>(
        `UPDATE payments
         SET status = 'PROCESSING', provider_ref = $2, version = version + 1, updated_at = now()
         WHERE id = $1 AND status = 'CREATED'
         RETURNING *`,
        [paymentId, intentId],
      );
      const row =
        updated.rows[0] ??
        (await pool.query<PaymentRow>('SELECT * FROM payments WHERE id = $1', [paymentId]))
          .rows[0]!;

      return { payment: toPaymentDto(row) };
    },

    async getById(paymentId, userId) {
      const res = await pool.query<PaymentRow>('SELECT * FROM payments WHERE id = $1', [paymentId]);
      const row = res.rows[0];
      if (!row || row.user_id !== userId) {
        throw notFound('PAYMENT_NOT_FOUND', 'Payment not found');
      }
      return toPaymentDto(row);
    },

    async listByUserAndBooking(userId, bookingId) {
      const res = bookingId
        ? await pool.query<PaymentRow>(
            `SELECT * FROM payments
             WHERE user_id = $1 AND booking_id = $2
             ORDER BY created_at DESC`,
            [userId, bookingId],
          )
        : await pool.query<PaymentRow>(
            `SELECT * FROM payments
             WHERE user_id = $1
             ORDER BY created_at DESC
             LIMIT 50`,
            [userId],
          );
      return { items: res.rows.map(toPaymentDto) };
    },

    async getLatestByBookingInternal(bookingId) {
      const res = await pool.query<PaymentRow>(
        `SELECT * FROM payments
         WHERE booking_id = $1
         ORDER BY (status <> 'FAILED') DESC, created_at DESC
         LIMIT 1`,
        [bookingId],
      );
      const row = res.rows[0];
      return row ? toPaymentDto(row) : null;
    },

    async handleWebhook(event) {
      return withTransaction(pool, async (client) => {
        const dedupeRes = await client.query<{ provider_event_id: string }>(
          `INSERT INTO webhook_events (provider_event_id, type, payload)
           VALUES ($1, $2, $3::jsonb)
           ON CONFLICT (provider_event_id) DO NOTHING
           RETURNING provider_event_id`,
          [event.id, event.type, JSON.stringify(event)],
        );
        if (dedupeRes.rowCount === 0) {
          return { duplicate: true };
        }

        const payRes = await client.query<PaymentRow>(
          `SELECT * FROM payments WHERE provider_ref = $1 FOR UPDATE`,
          [event.data.intentId],
        );
        const payment = payRes.rows[0];
        if (!payment) {
          return { duplicate: false, ignored: true };
        }

        if (event.type === 'payment.succeeded' && payment.status === 'PROCESSING') {
          await client.query(
            `UPDATE payments
             SET status = 'SUCCEEDED', version = version + 1, updated_at = now()
             WHERE id = $1 AND status = 'PROCESSING'`,
            [payment.id],
          );
          await insertPaymentOutbox(client, 'payment.succeeded', payment.id, {
            paymentId: payment.id,
            bookingId: payment.booking_id,
            userId: payment.user_id,
            amountPaise: payment.amount_paise,
            providerRef: payment.provider_ref ?? event.data.intentId,
          });
          return { duplicate: false };
        }

        if (event.type === 'payment.failed' && payment.status === 'PROCESSING') {
          const reason = event.data.reason ?? 'PAYMENT_FAILED';
          await client.query(
            `UPDATE payments
             SET status = 'FAILED', failure_reason = $2, version = version + 1, updated_at = now()
             WHERE id = $1 AND status = 'PROCESSING'`,
            [payment.id, reason],
          );
          await insertPaymentOutbox(client, 'payment.failed', payment.id, {
            paymentId: payment.id,
            bookingId: payment.booking_id,
            userId: payment.user_id,
            reason,
          });
          return { duplicate: false };
        }

        if (event.type === 'refund.succeeded' && payment.status === 'REFUND_PENDING') {
          const refundRef = event.data.refundId ?? null;
          await client.query(
            `UPDATE payments
             SET status = 'REFUNDED', refund_ref = COALESCE($2, refund_ref),
                 version = version + 1, updated_at = now()
             WHERE id = $1 AND status = 'REFUND_PENDING'`,
            [payment.id, refundRef],
          );
          await insertPaymentOutbox(client, 'payment.refunded', payment.id, {
            paymentId: payment.id,
            bookingId: payment.booking_id,
            userId: payment.user_id,
            amountPaise: payment.amount_paise,
            ...(refundRef ? { refundRef } : {}),
          });
          return { duplicate: false };
        }

        // Out-of-order or already-final state transition: recorded in webhook_events and ignored.
        return { duplicate: false, ignored: true };
      });
    },

    async initiateRefundForBooking(bookingId) {
      // Short independent transaction sets REFUND_PENDING before the external HTTP call.
      const target = await withTransaction(pool, async (client) => {
        const res = await client.query<PaymentRow>(
          `SELECT * FROM payments
           WHERE booking_id = $1 AND status IN ('SUCCEEDED', 'REFUND_PENDING')
           ORDER BY created_at DESC
           LIMIT 1
           FOR UPDATE`,
          [bookingId],
        );
        const row = res.rows[0];
        if (!row || !row.provider_ref) return null;

        if (row.status === 'SUCCEEDED') {
          await client.query(
            `UPDATE payments
             SET status = 'REFUND_PENDING', version = version + 1, updated_at = now()
             WHERE id = $1 AND status = 'SUCCEEDED'`,
            [row.id],
          );
        }
        return { paymentId: row.id, providerRef: row.provider_ref };
      });

      if (!target) return;

      // External provider call outside any DB transaction; idempotency makes retries completely safe.
      await providerClient.createRefund({
        idempotencyKey: `refund:${target.paymentId}`,
        intentId: target.providerRef,
        webhookUrl: selfWebhookUrl,
      });
    },
  };
}
