export function fnv1aHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  // Murmur3 fmix32 avalanche so sequential/UUIDv7 seeds scatter evenly across the palette.
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

export const POSTER_PALETTE = [
  { dark: '#5EE6F2', light: '#0A7F8D' }, // cyan
  { dark: '#FF7EB6', light: '#BE185D' }, // pink
  { dark: '#F5B940', light: '#B45309' }, // amber
  { dark: '#7CA8FF', light: '#1D4ED8' }, // blue
  { dark: '#FF7A6B', light: '#C2412D' }, // coral
  { dark: '#3DDC84', light: '#137A3F' }, // green
  { dark: '#B490FF', light: '#6D28D9' }, // violet
  { dark: '#E5DC52', light: '#854D0E' }, // yellow
] as const;

export function pickPosterPalette(seed: string) {
  const index = fnv1aHash(seed) % POSTER_PALETTE.length;
  return POSTER_PALETTE[index]!;
}
