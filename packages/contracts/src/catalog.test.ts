import { describe, expect, it } from 'vitest';
import { ScreenLayout } from './catalog.js';

const validLayout = {
  rows: ['A', 'B', 'C', 'D'],
  seatsPerRow: 10,
  aisleAfter: [3, 7],
  tiers: [
    { name: 'CLASSIC', rows: ['A', 'B'], price: 20000 },
    { name: 'PRIME', rows: ['C', 'D'], price: 32000 },
  ],
  blocked: ['A1', 'D10'],
};

describe('@cinebook/contracts/catalog ScreenLayout', () => {
  it('accepts a valid screen layout', () => {
    expect(ScreenLayout.parse(validLayout)).toEqual(validLayout);
  });

  it('rejects duplicate rows', () => {
    const res = ScreenLayout.safeParse({ ...validLayout, rows: ['A', 'A', 'C', 'D'] });
    expect(res.success).toBe(false);
  });

  it('rejects aisles outside 1..seatsPerRow-1', () => {
    expect(ScreenLayout.safeParse({ ...validLayout, aisleAfter: [0] }).success).toBe(false);
    expect(ScreenLayout.safeParse({ ...validLayout, aisleAfter: [10] }).success).toBe(false);
  });

  it('requires every row to belong to exactly one tier', () => {
    const missingRow = ScreenLayout.safeParse({
      ...validLayout,
      tiers: [{ name: 'CLASSIC', rows: ['A', 'B', 'C'], price: 20000 }],
    });
    expect(missingRow.success).toBe(false);

    const dupRow = ScreenLayout.safeParse({
      ...validLayout,
      tiers: [
        { name: 'CLASSIC', rows: ['A', 'B', 'C'], price: 20000 },
        { name: 'PRIME', rows: ['C', 'D'], price: 32000 },
      ],
    });
    expect(dupRow.success).toBe(false);

    const unknownRow = ScreenLayout.safeParse({
      ...validLayout,
      tiers: [
        { name: 'CLASSIC', rows: ['A', 'B'], price: 20000 },
        { name: 'PRIME', rows: ['C', 'D', 'Z'], price: 32000 },
      ],
    });
    expect(unknownRow.success).toBe(false);
  });

  it('rejects blocked seats that do not exist in the layout', () => {
    expect(ScreenLayout.safeParse({ ...validLayout, blocked: ['Z1'] }).success).toBe(false);
    expect(ScreenLayout.safeParse({ ...validLayout, blocked: ['A11'] }).success).toBe(false);
    expect(ScreenLayout.safeParse({ ...validLayout, blocked: ['invalid'] }).success).toBe(false);
  });
});
