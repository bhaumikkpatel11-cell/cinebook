import type {
  PaymentScenario,
  PaymentStatus,
  ProviderWebhookEvent,
} from '@cinebook/contracts/payment';
import type { PoolClient } from '@cinebook/db';
import { uuidv7 } from 'uuidv7';

interface LockedPaymentRow {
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

export async function insertPaymentOutboxEvent(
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

/**
 * Shared transition applier used by both provider webhooks and reconciliation rule 1.
 * Deduplicates by `webhook_events.provider_event_id` (real `evt_*` or synthetic `recon:<paymentId>:<status>`).
 */
export async function applyPaymentEvent(
  client: PoolClient,
  event: ProviderWebhookEvent,
): Promise<{ duplicate: boolean; ignored?: boolean }> {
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

  const payRes = await client.query<LockedPaymentRow>(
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
    await insertPaymentOutboxEvent(client, 'payment.succeeded', payment.id, {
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
    await insertPaymentOutboxEvent(client, 'payment.failed', payment.id, {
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
    await insertPaymentOutboxEvent(client, 'payment.refunded', payment.id, {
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
}
