import type { ProviderWebhookEvent } from '@cinebook/contracts/payment';
import { withTransaction, type Pool } from '@cinebook/db';
import { AppError, httpClient } from '@cinebook/http';
import type { Logger } from '@cinebook/logger';
import type { RedisClient } from '@cinebook/redis';
import type { PaymentService } from '../services/payment.service.js';
import { applyPaymentEvent, insertPaymentOutboxEvent } from '../webhooks/apply.js';

const LOCK_KEY = 'lock:reconcile';
const RELEASE_LOCK_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

interface PaymentRow {
  id: string;
  booking_id: string;
  user_id: string;
  amount_paise: number;
  status: string;
  provider_ref: string | null;
  updated_at: Date;
}

interface ProviderIntentDto {
  id: string;
  reference: string;
  amountPaise: number;
  status: 'processing' | 'succeeded' | 'failed';
  scenario?: string;
}

interface InternalBookingDto {
  id: string;
  status: string;
  expiresAt: string;
}

export interface ReconcileWorkerOptions {
  pool: Pool;
  redis: RedisClient;
  paymentService: PaymentService;
  providerUrl: string;
  bookingUrl: string;
  internalToken: string;
  logger: Logger;
  workerId: string;
  intervalMs?: number;
  lockTtlMs?: number;
  processingStuckMs?: number;
  createdStuckMs?: number;
  succeededStuckMs?: number;
  batchSize?: number;
  /** Optional hook to supply confirmed booking IDs from an internal listing endpoint when available. */
  listConfirmedBookingIds?: () => Promise<string[]>;
}

export interface ReconcilePassResult {
  skipped: boolean;
  rule1: number;
  rule2: number;
  rule3: number;
  rule4: number;
}

export interface ReconcileWorker {
  runOnce(): Promise<ReconcilePassResult>;
  start(): void;
  stop(): Promise<void>;
}

export function createReconcileWorker(options: ReconcileWorkerOptions): ReconcileWorker {
  const {
    pool,
    redis,
    paymentService,
    providerUrl,
    bookingUrl,
    internalToken,
    logger,
    workerId,
    intervalMs = 15_000,
    lockTtlMs = 30_000,
    processingStuckMs = 30_000,
    createdStuckMs = 120_000,
    succeededStuckMs = 120_000,
    batchSize = 100,
    listConfirmedBookingIds,
  } = options;

  const providerClient = httpClient({ baseUrl: providerUrl, timeoutMs: 3000 });
  const bookingClient = httpClient({ baseUrl: bookingUrl, internalToken, timeoutMs: 3000 });

  let running = false;
  let timer: NodeJS.Timeout | null = null;
  let activePass: Promise<ReconcilePassResult> | null = null;

  async function releaseLock(): Promise<void> {
    try {
      await redis.eval(RELEASE_LOCK_LUA, 1, LOCK_KEY, workerId);
    } catch (err) {
      logger.warn({ err, workerId }, 'Failed to release reconcile lock');
    }
  }

  async function bumpMetric(key: string): Promise<void> {
    try {
      await redis.incr(key);
    } catch (err) {
      logger.warn({ err, key, workerId }, 'Failed to increment reconcile metric');
    }
  }

  async function fetchBooking(bookingId: string): Promise<InternalBookingDto | null> {
    try {
      return await bookingClient.get<InternalBookingDto>(`/internal/bookings/${bookingId}`);
    } catch (err) {
      if (err instanceof AppError && err.status === 404) return null;
      logger.warn({ err, bookingId, workerId }, 'Reconcile booking lookup failed');
      return null;
    }
  }

  async function runRule2Created(): Promise<number> {
    const res = await pool.query<PaymentRow>(
      `SELECT id, booking_id, user_id, amount_paise, status, provider_ref, updated_at
       FROM payments
       WHERE status = 'CREATED'
         AND updated_at < now() - ($1::int * interval '1 millisecond')
       ORDER BY updated_at ASC
       LIMIT $2`,
      [createdStuckMs, batchSize],
    );

    let count = 0;
    for (const row of res.rows) {
      try {
        const lookup = await providerClient.get<{ items?: ProviderIntentDto[] }>(
          `/v1/intents?reference=${encodeURIComponent(row.id)}`,
        );
        const found = lookup.items?.[0];

        if (found) {
          const updated = await pool.query(
            `UPDATE payments
             SET status = 'PROCESSING', provider_ref = $2, version = version + 1, updated_at = now()
             WHERE id = $1 AND status = 'CREATED'`,
            [row.id, found.id],
          );
          if (updated.rowCount === 1) {
            count += 1;
            await bumpMetric('metrics:payment:reconciled:2');
            logger.info(
              {
                rule: 2,
                paymentId: row.id,
                bookingId: row.booking_id,
                action: 'linked_existing_intent',
                providerRef: found.id,
              },
              'Reconciled stuck CREATED payment',
            );
            // If provider already finished, let rule 1 settle it immediately in this same pass.
            if (found.status === 'succeeded' || found.status === 'failed') {
              await settleProcessingRow({ ...row, status: 'PROCESSING', provider_ref: found.id });
            }
          }
        } else {
          const marked = await withTransaction(pool, async (client) => {
            const upd = await client.query(
              `UPDATE payments
               SET status = 'FAILED', failure_reason = 'NEVER_SUBMITTED', version = version + 1, updated_at = now()
               WHERE id = $1 AND status = 'CREATED'`,
              [row.id],
            );
            if (upd.rowCount !== 1) return false;
            await insertPaymentOutboxEvent(client, 'payment.failed', row.id, {
              paymentId: row.id,
              bookingId: row.booking_id,
              userId: row.user_id,
              reason: 'NEVER_SUBMITTED',
            });
            return true;
          });
          if (marked) {
            count += 1;
            await bumpMetric('metrics:payment:reconciled:2');
            logger.info(
              {
                rule: 2,
                paymentId: row.id,
                bookingId: row.booking_id,
                action: 'marked_never_submitted',
              },
              'Reconciled stuck CREATED payment',
            );
          }
        }
      } catch (err) {
        logger.warn(
          { err, rule: 2, paymentId: row.id, bookingId: row.booking_id },
          'Rule 2 reconciliation failed for payment',
        );
      }
    }
    return count;
  }

  async function settleProcessingRow(row: PaymentRow): Promise<boolean> {
    if (!row.provider_ref) return false;
    const intent = await providerClient.get<ProviderIntentDto>(
      `/v1/intents/${encodeURIComponent(row.provider_ref)}`,
    );
    if (intent.status !== 'succeeded' && intent.status !== 'failed') {
      return false;
    }

    const syntheticEvent: ProviderWebhookEvent = {
      id: `recon:${row.id}:${intent.status}`,
      type: intent.status === 'succeeded' ? 'payment.succeeded' : 'payment.failed',
      createdAt: new Date().toISOString(),
      data: {
        intentId: intent.id,
        reference: row.id,
        amountPaise: row.amount_paise,
        ...(intent.status === 'failed' ? { reason: 'PAYMENT_FAILED' } : {}),
      },
    };

    const result = await withTransaction(pool, async (client) =>
      applyPaymentEvent(client, syntheticEvent),
    );
    if (!result.duplicate && !result.ignored) {
      await bumpMetric('metrics:payment:reconciled:1');
      logger.info(
        {
          rule: 1,
          paymentId: row.id,
          bookingId: row.booking_id,
          action: intent.status === 'succeeded' ? 'applied_succeeded' : 'applied_failed',
          syntheticEventId: syntheticEvent.id,
        },
        'Reconciled stuck PROCESSING payment',
      );
      return true;
    }
    return false;
  }

  async function runRule1Processing(): Promise<number> {
    const res = await pool.query<PaymentRow>(
      `SELECT id, booking_id, user_id, amount_paise, status, provider_ref, updated_at
       FROM payments
       WHERE status = 'PROCESSING'
         AND provider_ref IS NOT NULL
         AND updated_at < now() - ($1::int * interval '1 millisecond')
       ORDER BY updated_at ASC
       LIMIT $2`,
      [processingStuckMs, batchSize],
    );

    let count = 0;
    for (const row of res.rows) {
      try {
        if (await settleProcessingRow(row)) {
          count += 1;
        }
      } catch (err) {
        logger.warn(
          { err, rule: 1, paymentId: row.id, bookingId: row.booking_id },
          'Rule 1 reconciliation failed for payment',
        );
      }
    }
    return count;
  }

  async function runRule3Succeeded(): Promise<number> {
    const res = await pool.query<PaymentRow>(
      `SELECT id, booking_id, user_id, amount_paise, status, provider_ref, updated_at
       FROM payments
       WHERE status = 'SUCCEEDED'
         AND updated_at < now() - ($1::int * interval '1 millisecond')
       ORDER BY updated_at ASC
       LIMIT $2`,
      [succeededStuckMs, batchSize],
    );

    let count = 0;
    for (const row of res.rows) {
      try {
        const booking = await fetchBooking(row.booking_id);
        if (!booking) continue;

        if (
          booking.status === 'EXPIRED' ||
          booking.status === 'FAILED' ||
          booking.status === 'CANCELLED'
        ) {
          await paymentService.initiateRefundForBooking(row.booking_id);
          count += 1;
          await bumpMetric('metrics:payment:reconciled:3');
          logger.info(
            {
              rule: 3,
              paymentId: row.id,
              bookingId: row.booking_id,
              action: 'initiated_refund',
              bookingStatus: booking.status,
            },
            'Reconciled SUCCEEDED payment against closed booking',
          );
          continue;
        }

        if (booking.status === 'PENDING' && new Date(booking.expiresAt).getTime() > Date.now()) {
          await withTransaction(pool, async (client) => {
            await insertPaymentOutboxEvent(client, 'payment.succeeded', row.id, {
              paymentId: row.id,
              bookingId: row.booking_id,
              userId: row.user_id,
              amountPaise: row.amount_paise,
              providerRef: row.provider_ref ?? '',
            });
          });
          count += 1;
          await bumpMetric('metrics:payment:reconciled:3');
          logger.info(
            {
              rule: 3,
              paymentId: row.id,
              bookingId: row.booking_id,
              action: 're_emitted_payment_succeeded',
            },
            'Reconciled SUCCEEDED payment against active PENDING booking',
          );
        }
      } catch (err) {
        logger.warn(
          { err, rule: 3, paymentId: row.id, bookingId: row.booking_id },
          'Rule 3 reconciliation failed for payment',
        );
      }
    }
    return count;
  }

  async function runRule4Anomalies(): Promise<number> {
    // payment-service never reads cinebook_booking directly.
    // Audit confirmed IDs from the optional hook plus bookings known to payments without a live paid status.
    const candidateBookingIds = new Set<string>();

    if (listConfirmedBookingIds) {
      const hooked = await listConfirmedBookingIds().catch((err) => {
        logger.warn({ err, rule: 4 }, 'Confirmed booking list hook failed');
        return [] as string[];
      });
      for (const id of hooked.slice(0, batchSize)) candidateBookingIds.add(id);
    } else {
      // Page through booking-service internal confirmed list so bookings with zero payment rows are detected.
      try {
        let cursor: string | null = null;
        for (let page = 0; page < 10; page++) {
          const qs = new URLSearchParams({ status: 'CONFIRMED', limit: String(batchSize) });
          if (cursor) qs.set('cursor', cursor);
          const data = await bookingClient.get<{
            items?: Array<{ id: string; status: string }>;
            nextCursor?: string | null;
          }>(`/internal/bookings?${qs.toString()}`);
          for (const item of data.items ?? []) {
            candidateBookingIds.add(item.id);
          }
          if (!data.nextCursor) break;
          cursor = data.nextCursor;
        }
      } catch (err) {
        logger.warn({ err, rule: 4 }, 'Confirmed booking internal listing failed');
      }
    }

    const unpaidRes = await pool.query<{ booking_id: string }>(
      `SELECT booking_id
       FROM payments
       GROUP BY booking_id
       HAVING bool_and(status NOT IN ('SUCCEEDED', 'REFUND_PENDING', 'REFUNDED'))
       LIMIT $1`,
      [batchSize],
    );
    for (const row of unpaidRes.rows) candidateBookingIds.add(row.booking_id);

    let count = 0;
    for (const bookingId of candidateBookingIds) {
      const booking = await fetchBooking(bookingId);
      if (!booking || booking.status !== 'CONFIRMED') continue;

      const paidRes = await pool.query<{ exists: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM payments
           WHERE booking_id = $1 AND status IN ('SUCCEEDED', 'REFUND_PENDING', 'REFUNDED')
         ) AS exists`,
        [bookingId],
      );
      if (!paidRes.rows[0]?.exists) {
        count += 1;
        await bumpMetric('metrics:payment:anomalies');
        logger.error(
          {
            rule: 4,
            paymentId: null,
            bookingId,
            action: 'anomaly_detected_manual_review_required',
          },
          'Confirmed booking has no SUCCEEDED/REFUND payment — never auto-repaired',
        );
      }
    }
    return count;
  }

  async function runOnce(): Promise<ReconcilePassResult> {
    const acquired = await redis.set(LOCK_KEY, workerId, 'PX', lockTtlMs, 'NX');
    if (acquired !== 'OK') {
      return { skipped: true, rule1: 0, rule2: 0, rule3: 0, rule4: 0 };
    }

    try {
      // Run Rule 3 before Rules 2/1 so a payment settled in this pass is never re-emitted immediately in the same pass.
      const rule3 = await runRule3Succeeded();
      const rule2 = await runRule2Created();
      const rule1 = await runRule1Processing();
      const rule4 = await runRule4Anomalies();
      return { skipped: false, rule1, rule2, rule3, rule4 };
    } finally {
      await releaseLock();
    }
  }

  function scheduleNext() {
    if (!running) return;
    timer = setTimeout(() => {
      timer = null;
      if (!running) return;
      const p = runOnce()
        .catch((err) => {
          logger.error({ err, workerId }, 'Reconciliation pass failed');
          return { skipped: false, rule1: 0, rule2: 0, rule3: 0, rule4: 0 };
        })
        .finally(() => {
          if (activePass === p) activePass = null;
          scheduleNext();
        });
      activePass = p;
    }, intervalMs);
    timer.unref();
  }

  return {
    runOnce,
    start() {
      if (running) return;
      running = true;
      logger.info({ workerId, intervalMs, processingStuckMs }, 'Reconciliation worker started');
      scheduleNext();
    },
    async stop() {
      if (!running) return;
      running = false;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (activePass) {
        await activePass.catch(() => undefined);
      }
      logger.info({ workerId }, 'Reconciliation worker stopped');
    },
  };
}
