import { describe, expect, it } from 'vitest';
import { BookingLatePaymentEvent, CineBookEvent, PaymentSucceededEvent } from './events.js';

const ID_1 = '01960d8a-7f5b-7000-8000-000000000001';
const ID_2 = '01960d8a-7f5b-7000-8000-000000000002';
const ID_3 = '01960d8a-7f5b-7000-8000-000000000003';
const NOW = '2026-12-20T05:00:00.000Z';

describe('@cinebook/contracts/events', () => {
  it('validates booking.late_payment and payment.succeeded envelopes', () => {
    const late = BookingLatePaymentEvent.parse({
      eventId: ID_1,
      type: 'booking.late_payment',
      occurredAt: NOW,
      aggregateId: ID_2,
      version: 1,
      payload: { bookingId: ID_2, paymentId: ID_3, showId: ID_1, userId: ID_1 },
    });
    expect(late.type).toBe('booking.late_payment');

    const succeeded = PaymentSucceededEvent.parse({
      eventId: ID_1,
      type: 'payment.succeeded',
      occurredAt: NOW,
      aggregateId: ID_3,
      version: 1,
      payload: {
        paymentId: ID_3,
        bookingId: ID_2,
        userId: ID_1,
        amountPaise: 64000,
        providerRef: 'pi_abc',
      },
    });
    expect(CineBookEvent.parse(succeeded).type).toBe('payment.succeeded');
  });

  it('rejects wrong version or malformed payload', () => {
    const res = PaymentSucceededEvent.safeParse({
      eventId: ID_1,
      type: 'payment.succeeded',
      occurredAt: NOW,
      aggregateId: ID_3,
      version: 2,
      payload: { paymentId: ID_3 },
    });
    expect(res.success).toBe(false);
  });
});
