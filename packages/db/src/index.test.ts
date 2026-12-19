import { describe, expect, it } from 'vitest';
import { isDeadlock, isSerializationFailure, isUniqueViolation } from './index.js';

describe('@cinebook/db error helpers', () => {
  it('detects unique violations with or without constraint filter', () => {
    const err = { code: '23505', constraint: 'uq_active_seat' };
    expect(isUniqueViolation(err)).toBe(true);
    expect(isUniqueViolation(err, 'uq_active_seat')).toBe(true);
    expect(isUniqueViolation(err, 'other_constraint')).toBe(false);
    expect(isUniqueViolation({ code: '22P02' })).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
  });

  it('detects deadlock (40P01) and serialization failure (40001)', () => {
    expect(isDeadlock({ code: '40P01' })).toBe(true);
    expect(isDeadlock({ code: '40001' })).toBe(false);
    expect(isSerializationFailure({ code: '40001' })).toBe(true);
    expect(isSerializationFailure({ code: '40P01' })).toBe(false);
  });
});
