import { z } from 'zod';
import { cursorPage, isoDateTime, paise, uuid } from './common.js';

export const SEAT_CODE_REGEX = /^[A-Z]{1,2}[0-9]{1,2}$/;

export const BookingStatus = z.enum(['PENDING', 'CONFIRMED', 'FAILED', 'EXPIRED', 'CANCELLED']);
export type BookingStatus = z.infer<typeof BookingStatus>;

export const BookingErrorCode = z.enum([
  'IDEMPOTENCY_KEY_REQUIRED',
  'IDEMPOTENCY_KEY_REUSED',
  'REQUEST_IN_PROGRESS',
  'SHOW_NOT_FOUND',
  'BOOKING_CLOSED',
  'INVALID_SEAT',
  'SEAT_TAKEN',
  'ACTIVE_HOLD_EXISTS',
  'INVALID_STATE',
  'CANCEL_WINDOW_CLOSED',
  'BOOKING_NOT_FOUND',
]);
export type BookingErrorCode = z.infer<typeof BookingErrorCode>;

export const SeatCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(SEAT_CODE_REGEX, 'Seat code must look like A1 or F12');
export type SeatCode = z.infer<typeof SeatCode>;

export const HoldRequest = z.object({
  showId: uuid,
  seats: z.array(SeatCode).min(1, 'Select at least 1 seat').max(50),
});
export type HoldRequest = z.infer<typeof HoldRequest>;

export const BookingSeatDto = z.object({
  code: SeatCode,
  tier: z.string().min(1),
  pricePaise: paise,
});
export type BookingSeatDto = z.infer<typeof BookingSeatDto>;

export const BookingDto = z.object({
  id: uuid,
  showId: uuid,
  status: BookingStatus,
  seats: z.array(BookingSeatDto),
  totalPaise: paise,
  expiresAt: isoDateTime,
  showStartsAt: isoDateTime,
  closeReason: z.string().nullable().optional(),
  paymentId: uuid.nullable().optional(),
  createdAt: isoDateTime,
});
export type BookingDto = z.infer<typeof BookingDto>;

export const HoldResponse = z.object({
  booking: BookingDto,
  serverNow: isoDateTime,
});
export type HoldResponse = z.infer<typeof HoldResponse>;

export const SeatMap = z.object({
  showId: uuid,
  booked: z.array(SeatCode),
  held: z.array(SeatCode),
  mine: z.array(SeatCode),
  serverNow: isoDateTime,
});
export type SeatMap = z.infer<typeof SeatMap>;

export const AvailabilityStatus = z.enum(['AVAILABLE', 'FILLING_FAST', 'SOLD_OUT']);
export type AvailabilityStatus = z.infer<typeof AvailabilityStatus>;

export const AvailabilityItem = z.object({
  status: AvailabilityStatus,
  seatsLeft: z.number().int().nonnegative(),
});
export type AvailabilityItem = z.infer<typeof AvailabilityItem>;

export const Availability = z.record(uuid, AvailabilityItem);
export type Availability = z.infer<typeof Availability>;

export const AvailabilityQuery = z.object({
  showIds: z
    .string()
    .trim()
    .min(1)
    .transform((raw) =>
      raw
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean),
    )
    .refine((ids) => ids.length >= 1 && ids.length <= 50, 'Provide between 1 and 50 showIds')
    .refine(
      (ids) => ids.every((id) => uuid.safeParse(id).success),
      'Every showId must be a valid UUID',
    ),
});
export type AvailabilityQuery = z.infer<typeof AvailabilityQuery>;

export const MyBookingsFilter = z.enum(['upcoming', 'past', 'cancelled']);
export type MyBookingsFilter = z.infer<typeof MyBookingsFilter>;

export const MyBookingsQuery = z.object({
  status: MyBookingsFilter.optional(),
  cursor: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type MyBookingsQuery = z.infer<typeof MyBookingsQuery>;

export const MyBookingItem = BookingDto.extend({
  movieTitle: z.string().nullable(),
  theaterName: z.string().nullable(),
});
export type MyBookingItem = z.infer<typeof MyBookingItem>;

export const MyBookingsPage = cursorPage(MyBookingItem);
export type MyBookingsPage = z.infer<typeof MyBookingsPage>;

export const InternalConfirmBody = z.object({
  paymentId: uuid,
});
export type InternalConfirmBody = z.infer<typeof InternalConfirmBody>;

export const InternalFailBody = z.object({
  reason: z.string().trim().min(1).max(120).default('PAYMENT_FAILED'),
});
export type InternalFailBody = z.infer<typeof InternalFailBody>;

export const TransitionOutcome = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('CONFIRMED') }),
  z.object({ outcome: z.literal('ALREADY_CONFIRMED') }),
  z.object({ outcome: z.literal('LATE'), status: BookingStatus }),
  z.object({ outcome: z.literal('FAILED') }),
  z.object({ outcome: z.literal('EXPIRED') }),
  z.object({ outcome: z.literal('CANCELLED') }),
  z.object({ outcome: z.literal('NOOP'), status: BookingStatus }),
  z.object({ outcome: z.literal('NOT_FOUND') }),
]);
export type TransitionOutcome = z.infer<typeof TransitionOutcome>;

// Outbox event envelope + payload schemas for booking domain events.
function bookingEventEnvelope<TType extends string, TPayload extends z.ZodTypeAny>(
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

export const BookingHeldEvent = bookingEventEnvelope(
  'booking.held',
  z.object({
    bookingId: uuid,
    showId: uuid,
    userId: uuid,
    seats: z.array(SeatCode).min(1),
    expiresAt: isoDateTime,
    totalPaise: paise,
  }),
);
export type BookingHeldEvent = z.infer<typeof BookingHeldEvent>;

export const BookingConfirmedEvent = bookingEventEnvelope(
  'booking.confirmed',
  z.object({
    bookingId: uuid,
    showId: uuid,
    userId: uuid,
    paymentId: uuid,
    seats: z.array(SeatCode).min(1),
    totalPaise: paise,
  }),
);
export type BookingConfirmedEvent = z.infer<typeof BookingConfirmedEvent>;

export const BookingFailedEvent = bookingEventEnvelope(
  'booking.failed',
  z.object({
    bookingId: uuid,
    showId: uuid,
    userId: uuid,
    seats: z.array(SeatCode).min(1),
    reason: z.string(),
  }),
);
export type BookingFailedEvent = z.infer<typeof BookingFailedEvent>;

export const BookingExpiredEvent = bookingEventEnvelope(
  'booking.expired',
  z.object({
    bookingId: uuid,
    showId: uuid,
    userId: uuid,
    seats: z.array(SeatCode).min(1),
    reason: z.string(),
  }),
);
export type BookingExpiredEvent = z.infer<typeof BookingExpiredEvent>;

export const BookingReleasedEvent = bookingEventEnvelope(
  'booking.released',
  z.object({
    bookingId: uuid,
    showId: uuid,
    userId: uuid,
    seats: z.array(SeatCode).min(1),
    reason: z.string(),
  }),
);
export type BookingReleasedEvent = z.infer<typeof BookingReleasedEvent>;

export const BookingCancelledEvent = bookingEventEnvelope(
  'booking.cancelled',
  z.object({
    bookingId: uuid,
    showId: uuid,
    userId: uuid,
    paymentId: uuid.nullable(),
    seats: z.array(SeatCode).min(1),
    totalPaise: paise,
    reason: z.string(),
  }),
);
export type BookingCancelledEvent = z.infer<typeof BookingCancelledEvent>;

export const BookingDomainEvent = z.discriminatedUnion('type', [
  BookingHeldEvent,
  BookingConfirmedEvent,
  BookingFailedEvent,
  BookingExpiredEvent,
  BookingReleasedEvent,
  BookingCancelledEvent,
]);
export type BookingDomainEvent = z.infer<typeof BookingDomainEvent>;
