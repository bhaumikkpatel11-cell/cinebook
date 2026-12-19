import { describe, expect, it } from 'vitest';
import { buildCacheKey } from './cache/index.js';
import { computeLayoutCapacity, computeShowTiers, computeTierPricePaise } from './pricing.js';
import { COMPACT_LAYOUT, IMAX_LAYOUT, STANDARD_LAYOUT } from './seed/layouts.js';
import { generateSlotsForScreenDay } from './shows/generator.js';
import { getIstDayBounds } from './time.js';
import { extractCertification, extractTrailerKey, mapTmdbMovie } from './tmdb/mapper.js';

describe('catalog-service unit tests', () => {
  it('computes tier pricing rounded to whole rupees in paise', () => {
    expect(computeTierPricePaise(20000, '2D')).toBe(20000);
    expect(computeTierPricePaise(20000, '3D')).toBe(24000);
    expect(computeTierPricePaise(32000, 'IMAX')).toBe(48000);
    expect(computeTierPricePaise(55000, '4DX')).toBe(99000);
    expect(computeTierPricePaise(19900, '3D')).toBe(23900); // 238.80 -> 239.00

    const tiers = computeShowTiers(STANDARD_LAYOUT, 'IMAX');
    expect(tiers.map((t) => ({ name: t.name, pricePaise: t.pricePaise }))).toEqual([
      { name: 'CLASSIC', pricePaise: 30000 },
      { name: 'PRIME', pricePaise: 48000 },
      { name: 'RECLINER', pricePaise: 82500 },
    ]);
  });

  it('computes screen capacity excluding blocked seats', () => {
    expect(computeLayoutCapacity(STANDARD_LAYOUT)).toBe(12 * 18 - 2);
    expect(computeLayoutCapacity(COMPACT_LAYOUT)).toBe(8 * 14 - 1);
    expect(computeLayoutCapacity(IMAX_LAYOUT)).toBe(14 * 22 - 2);
  });

  it('generates non-overlapping slots with 20-min cleaning gaps and last start <= 23:30 IST', () => {
    const movies = [
      { id: 'm1', runtimeMin: 140, popularity: 100, languages: ['Hindi', 'English'] },
      { id: 'm2', runtimeMin: 120, popularity: 80, languages: ['English'] },
      { id: 'm3', runtimeMin: 110, popularity: 60, languages: ['Tamil'] },
    ];
    const dateStr = '2026-12-21';
    const slots = generateSlotsForScreenDay({
      screen: { id: 'screen-imax-1', name: 'Audi 1 (IMAX)', isImax: true },
      dateStr,
      movies,
    });

    expect(slots.length).toBeGreaterThanOrEqual(4);
    const { start, end } = getIstDayBounds(dateStr);
    const lastAllowedStart = new Date(`${dateStr}T23:30:00+05:30`).getTime();

    for (let i = 0; i < slots.length; i++) {
      const s = slots[i]!;
      expect(s.startsAt.getTime()).toBeGreaterThanOrEqual(start.getTime());
      expect(s.startsAt.getTime()).toBeLessThan(end.getTime());
      expect(s.startsAt.getTime()).toBeLessThanOrEqual(lastAllowedStart);
      expect(s.format).toBe('IMAX');

      if (i > 0) {
        const prev = slots[i - 1]!;
        const gapMs = s.startsAt.getTime() - prev.endsAt.getTime();
        expect(gapMs).toBeGreaterThanOrEqual(20 * 60 * 1000);
      }
    }
  });

  it('normalizes cache keys regardless of parameter order', () => {
    const k1 = buildCacheKey('movies', 2, { city: 'bengaluru', genre: 'Sci-Fi', q: undefined });
    const k2 = buildCacheKey('movies', 2, { genre: 'Sci-Fi', city: 'bengaluru', q: '' });
    const k3 = buildCacheKey('movies', 3, { genre: 'Sci-Fi', city: 'bengaluru' });

    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
  });

  it('maps TMDB movie detail extracting IN certification, official YouTube trailer, and skipping missing runtime', () => {
    const cert = extractCertification(
      {
        results: [
          { iso_3166_1: 'US', release_dates: [{ certification: 'PG-13' }] },
          { iso_3166_1: 'IN', release_dates: [{ certification: 'UA' }] },
        ],
      },
      'IN',
    );
    expect(cert).toBe('UA');

    const trailer = extractTrailerKey({
      results: [
        { site: 'YouTube', type: 'Teaser', official: true, key: 'teaser-key' },
        { site: 'YouTube', type: 'Trailer', official: false, key: 'fan-trailer' },
        { site: 'YouTube', type: 'Trailer', official: true, key: 'official-trailer' },
      ],
    });
    expect(trailer).toBe('official-trailer');

    expect(mapTmdbMovie({ id: 1, title: 'No Runtime', runtime: 0 }, 'NOW_SHOWING')).toBeNull();

    const mapped = mapTmdbMovie(
      {
        id: 42,
        title: 'Test Film',
        overview: 'Great film',
        runtime: 132,
        release_date: '2026-12-01',
        spoken_languages: [{ english_name: 'Hindi' }, { english_name: 'English' }],
        genres: [{ name: 'Sci-Fi' }, { name: 'Drama' }],
        poster_path: '/poster.jpg',
        backdrop_path: '/backdrop.jpg',
        vote_average: 8.34,
        popularity: 99.1,
        release_dates: {
          results: [{ iso_3166_1: 'IN', release_dates: [{ certification: 'UA' }] }],
        },
        videos: { results: [{ site: 'YouTube', type: 'Trailer', official: true, key: 'abc123' }] },
      },
      'NOW_SHOWING',
      'IN',
    );

    expect(mapped).toMatchObject({
      tmdbId: 42,
      title: 'Test Film',
      runtimeMin: 132,
      certification: 'UA',
      rating: 8.3,
      trailerYoutubeKey: 'abc123',
      status: 'NOW_SHOWING',
    });
  });
});
