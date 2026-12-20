import type { InternalShowDetail } from '@cinebook/contracts/catalog';
import { describe, expect, it } from 'vitest';
import { computeRequestHash } from './middleware/idempotency.js';
import {
  computeAvailability,
  normalizeAndSortSeats,
  resolveSeatsFromShow,
} from './services/booking.service.js';

const sampleShow: InternalShowDetail = {
  id: '01960d8a-7f5b-7000-8000-000000000001',
  startsAt: '2026-12-25T10:00:00.000Z',
  endsAt: '2026-12-25T12:30:00.000Z',
  format: '2D',
  language: 'Hindi',
  version: 1,
  status: 'SCHEDULED',
  layoutVersion: 1,
  movie: {
    id: '01960d8a-7f5b-7000-8000-000000000010',
    title: 'Monsoon Protocol',
    runtimeMin: 140,
    certification: 'UA',
    posterUrl: null,
  },
  theater: {
    id: '01960d8a-7f5b-7000-8000-000000000020',
    name: 'Orion Luxe',
    address: 'Rajajinagar',
    citySlug: 'bengaluru',
    cityName: 'Bengaluru',
  },
  screen: {
    id: '01960d8a-7f5b-7000-8000-000000000030',
    name: 'Audi 1',
    capacity: 100,
    layout: {
      rows: ['A', 'B', 'C'],
      seatsPerRow: 10,
      aisleAfter: [5],
      tiers: [
        { name: 'CLASSIC', rows: ['A'], price: 20000 },
        { name: 'PRIME', rows: ['B', 'C'], price: 32000 },
      ],
      blocked: ['A1'],
    },
  },
  tiers: [
    { name: 'CLASSIC', rows: ['A'], pricePaise: 20000 },
    { name: 'PRIME', rows: ['B', 'C'], pricePaise: 32000 },
  ],
};

describe('booking-service unit tests', () => {
  it('computes canonical SHA-256 request hashes invariant to object key order', () => {
    const h1 = computeRequestHash('POST', '/bookings/hold', {
      showId: 's1',
      seats: ['A1', 'A2'],
    });
    const h2 = computeRequestHash('post', '/bookings/hold', {
      seats: ['A1', 'A2'],
      showId: 's1',
    });
    const h3 = computeRequestHash('POST', '/bookings/hold', {
      showId: 's1',
      seats: ['A1', 'A3'],
    });
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });

  it('dedupes, uppercases, and sorts seat codes deterministically', () => {
    expect(normalizeAndSortSeats(['b2', ' A1 ', 'B2', 'a10'])).toEqual(['A1', 'A10', 'B2']);
  });

  it('validates seats against layout and detects blocked or unknown seats', () => {
    const res = resolveSeatsFromShow(sampleShow, ['A1', 'A2', 'B5', 'Z9', 'A99']);
    expect(res.valid).toEqual([
      { code: 'A2', tier: 'CLASSIC', pricePaise: 20000 },
      { code: 'B5', tier: 'PRIME', pricePaise: 32000 },
    ]);
    expect(res.invalid).toEqual(['A1', 'Z9', 'A99']);
  });

  it('computes availability threshold boundaries (0%, 69%, 70%, 100%)', () => {
    expect(computeAvailability(100, 0)).toEqual({ status: 'AVAILABLE', seatsLeft: 100 });
    expect(computeAvailability(100, 69)).toEqual({ status: 'AVAILABLE', seatsLeft: 31 });
    expect(computeAvailability(100, 70)).toEqual({ status: 'FILLING_FAST', seatsLeft: 30 });
    expect(computeAvailability(100, 100)).toEqual({ status: 'SOLD_OUT', seatsLeft: 0 });
  });
});
