import { z } from 'zod';
import {
  BookingCancelledEvent,
  BookingConfirmedEvent,
  BookingExpiredEvent,
  BookingFailedEvent,
  BookingHeldEvent,
  BookingReleasedEvent,
} from './booking.js';
import { isoDateTime, paise, uuid } from './common.js';

export const STREAM_BOOKING = 'stream:booking';
export const STREAM_PAYMENT = 'stream:payment';
export const STREAM_DLQ = 'stream:dlq';

function eventEnvelope<TType extends string, TPayload extends z.ZodTypeAny>(
  type: TType,
  payload: TPayload,
) {
  return z.object({
    eventId: uuid,
    type: z.literal(type),
    occurredAt: isoDateTime,
    aggregateId: uuid,
    version: z.literal(1),
    payload,
  });
}

export const EventEnvelopeBase = z.object({
  eventId: uuid,
  type: z.string().min(1),
  occurredAt: isoDateTime,
  aggregateId: uuid,
  version: z.literal(1),
  payload: z.record(z.unknown()),
});
export type EventEnvelopeBase = z.infer<typeof EventEnvelopeBase>;

export const BookingLatePaymentEvent = eventEnvelope(
  'booking.late_payment',
  z.object({
    bookingId: uuid,
    paymentId: uuid,
    showId: uuid,
    userId: uuid,
    reason: z.string().min(1).optional(),
  }),
);
export type BookingLatePaymentEvent = z.infer<typeof BookingLatePaymentEvent>;

export const PaymentSucceededEvent = eventEnvelope(
  'payment.succeeded',
  z.object({
    paymentId: uuid,
    bookingId: uuid,
    userId: uuid,
    amountPaise: paise,
    providerRef: z.string().min(1),
  }),
);
export type PaymentSucceededEvent = z.infer<typeof PaymentSucceededEvent>;

export const PaymentFailedEvent = eventEnvelope(
  'payment.failed',
  z.object({
    paymentId: uuid,
    bookingId: uuid,
    userId: uuid,
    reason: z.string().min(1),
  }),
);
export type PaymentFailedEvent = z.infer<typeof PaymentFailedEvent>;

export const PaymentRefundedEvent = eventEnvelope(
  'payment.refunded',
  z.object({
    paymentId: uuid,
    bookingId: uuid,
    userId: uuid,
    amountPaise: paise,
    refundRef: z.string().min(1).optional(),
  }),
);
export type PaymentRefundedEvent = z.infer<typeof PaymentRefundedEvent>;

export const CineBookEvent = z.discriminatedUnion('type', [
  BookingHeldEvent,
  BookingConfirmedEvent,
  BookingFailedEvent,
  BookingExpiredEvent,
  BookingReleasedEvent,
  BookingCancelledEvent,
  BookingLatePaymentEvent,
  PaymentSucceededEvent,
  PaymentFailedEvent,
  PaymentRefundedEvent,
]);
export type CineBookEvent = z.infer<typeof CineBookEvent>;

export {
  BookingHeldEvent,
  BookingConfirmedEvent,
  BookingFailedEvent,
  BookingExpiredEvent,
  BookingReleasedEvent,
  BookingCancelledEvent,
};

export const EventSchemaByType = {
  'booking.held': BookingHeldEvent,
  'booking.confirmed': BookingConfirmedEvent,
  'booking.failed': BookingFailedEvent,
  'booking.expired': BookingExpiredEvent,
  'booking.released': BookingReleasedEvent,
  'booking.cancelled': BookingCancelledEvent,
  'booking.late_payment': BookingLatePaymentEvent,
  'payment.succeeded': PaymentSucceededEvent,
  'payment.failed': PaymentFailedEvent,
  'payment.refunded': PaymentRefundedEvent,
} as const;
