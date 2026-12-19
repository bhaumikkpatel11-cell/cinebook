import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { cursorPage, ErrorResponse, isoDateTime, paise, Role, uuid } from './common.js';

describe('@cinebook/contracts/common', () => {
  it('validates Role enum', () => {
    expect(Role.parse('USER')).toBe('USER');
    expect(Role.parse('ADMIN')).toBe('ADMIN');
    expect(Role.safeParse('SUPERADMIN').success).toBe(false);
  });

  it('validates uuid, isoDateTime, and paise', () => {
    expect(uuid.safeParse('01960d8a-7f5b-7000-8000-000000000001').success).toBe(true);
    expect(uuid.safeParse('not-a-uuid').success).toBe(false);

    expect(isoDateTime.safeParse('2026-12-20T12:00:00Z').success).toBe(true);
    expect(isoDateTime.safeParse('2026-12-20T17:30:00+05:30').success).toBe(true);
    expect(isoDateTime.safeParse('2026-12-20').success).toBe(false);

    expect(paise.safeParse(0).success).toBe(true);
    expect(paise.safeParse(64000).success).toBe(true);
    expect(paise.safeParse(-100).success).toBe(false);
    expect(paise.safeParse(12.5).success).toBe(false);
  });

  it('validates ErrorResponse shape', () => {
    expect(
      ErrorResponse.safeParse({
        error: {
          code: 'SEAT_TAKEN',
          message: 'Seat F7 is already held',
          requestId: 'req-123',
          details: { seats: ['F7'] },
        },
      }).success,
    ).toBe(true);
  });

  it('builds a cursorPage schema', () => {
    const schema = cursorPage(z.object({ id: uuid }));
    expect(
      schema.parse({
        items: [{ id: '01960d8a-7f5b-7000-8000-000000000001' }],
        nextCursor: null,
      }),
    ).toEqual({
      items: [{ id: '01960d8a-7f5b-7000-8000-000000000001' }],
      nextCursor: null,
    });
  });
});
