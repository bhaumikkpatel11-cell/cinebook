import { describe, expect, it } from 'vitest';
import { AvailabilityQuery, BookingDomainEvent, HoldRequest, SeatMap } from './booking.js';

const ID_1 = '01960d8a-7f5b-7000-8000-000000000001';
const ID_2 = '01960d8a-7f5b-7000-8000-000000000002';
const ID_3 = '01960d8a-7f5b-7000-8000-000000000003';

describe('booking contracts', () => {
  it('normalizes seat codes to uppercase and validates HoldRequest', () => {
    const parsed = HoldRequest.parse({ showId: ID_1, seats: [' f7 ', 'a1'] });
    expect(parsed.seats).toEqual(['F7', 'A1']);
    expect(() => HoldRequest.parse({ showId: ID_1, seats: [] })).toThrow();
    expect(() => HoldRequest.parse({ showId: ID_1, seats: ['BAD!'] })).toThrow();
  });

  it('validates AvailabilityQuery comma-separated UUIDs (1..50)', () => {
    const parsed = AvailabilityQuery.parse({ showIds: `${ID_1}, ${ID_2}` });
    expect(parsed.showIds).toEqual([ID_1, ID_2]);
    expect(() => AvailabilityQuery.parse({ showIds: 'not-a-uuid' })).toThrow();
    const tooMany = Array.from({ length: 51 }, () => ID_1).join(',');
    expect(() => AvailabilityQuery.parse({ showIds: tooMany })).toThrow();
  });

  it('validates SeatMap and booking outbox event discriminated union', () => {
    const seatMap = SeatMap.parse({
      showId: ID_1,
      booked: ['A1'],
      held: ['B2'],
      mine: ['F7'],
      serverNow: '2026-12-20T00:00:00.000Z',
    });
    expect(seatMap.mine).toEqual(['F7']);

    const ev = BookingDomainEvent.parse({
      eventId: ID_3,
      type: 'booking.held',
      occurredAt: '2026-12-20T00:00:00.000Z',
      aggregateId: ID_2,
      version: 1,
      payload: {
        bookingId: ID_2,
        showId: ID_1,
        userId: ID_3,
        seats: ['F7'],
        expiresAt: '2026-12-20T00:05:00.000Z',
        totalPaise: 32000,
      },
    });
    expect(ev.type).toBe('booking.held');
  });
});
