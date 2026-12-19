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

export const POSTER_VAR_COUNT = 8;

export function pickPosterColorVar(seed: string): string {
  const index = (fnv1aHash(seed) % POSTER_VAR_COUNT) + 1;
  return `var(--poster-${index})`;
}
