import type { ScreenLayout } from '@cinebook/contracts/catalog';

export const STANDARD_LAYOUT: ScreenLayout = {
  rows: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'],
  seatsPerRow: 18,
  aisleAfter: [4, 14],
  tiers: [
    { name: 'CLASSIC', rows: ['A', 'B', 'C', 'D'], price: 20000 },
    { name: 'PRIME', rows: ['E', 'F', 'G', 'H', 'I', 'J'], price: 32000 },
    { name: 'RECLINER', rows: ['K', 'L'], price: 55000 },
  ],
  blocked: ['A1', 'A18'],
};

export const COMPACT_LAYOUT: ScreenLayout = {
  rows: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'],
  seatsPerRow: 14,
  aisleAfter: [3, 11],
  tiers: [
    { name: 'CLASSIC', rows: ['A', 'B', 'C'], price: 18000 },
    { name: 'PRIME', rows: ['D', 'E', 'F', 'G'], price: 28000 },
    { name: 'RECLINER', rows: ['H'], price: 48000 },
  ],
  blocked: ['A1'],
};

export const IMAX_LAYOUT: ScreenLayout = {
  rows: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N'],
  seatsPerRow: 22,
  aisleAfter: [5, 17],
  tiers: [
    { name: 'CLASSIC', rows: ['A', 'B', 'C', 'D'], price: 26000 },
    { name: 'PRIME', rows: ['E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'], price: 38000 },
    { name: 'RECLINER', rows: ['M', 'N'], price: 62000 },
  ],
  blocked: ['A1', 'A22'],
};

export const LAYOUT_TEMPLATES = {
  standard: STANDARD_LAYOUT,
  compact: COMPACT_LAYOUT,
  imax: IMAX_LAYOUT,
} as const;
