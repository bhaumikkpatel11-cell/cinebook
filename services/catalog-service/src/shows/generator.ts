import type { ShowFormat } from '@cinebook/contracts/catalog';
import { withTransaction, type Pool } from '@cinebook/db';
import type { Logger } from '@cinebook/logger';
import { uuidv7 } from 'uuidv7';
import type { CatalogCache } from '../cache/index.js';
import { addDaysToDate, getIstDayBounds, getTodayIstDate, istTimeToDate } from '../time.js';

export const SHOW_GEN_LOCK_KEY = 'lock:show-gen';
const ADS_BUFFER_MIN = 15;
const CLEANING_GAP_MIN = 20;
const FIRST_START_MIN = 9 * 60; // 09:00 IST
const LAST_START_MIN = 23 * 60 + 30; // 23:30 IST

export interface GeneratorMovie {
  id: string;
  runtimeMin: number;
  popularity: number;
  languages: string[];
}

export interface GeneratorScreen {
  id: string;
  name: string;
  isImax: boolean;
  theaterId?: string;
  screenIndex?: number;
}

export interface PlannedShowSlot {
  movieId: string;
  screenId: string;
  startsAt: Date;
  endsAt: Date;
  format: ShowFormat;
  language: string;
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pickWeightedMovie(movies: GeneratorMovie[], seed: number): GeneratorMovie {
  const totalWeight = movies.reduce((sum, m) => sum + Math.max(1, m.popularity), 0);
  const r = (seed % 10_000) / 10_000;
  let target = r * totalWeight;
  for (const movie of movies) {
    target -= Math.max(1, movie.popularity);
    if (target <= 0) return movie;
  }
  return movies[movies.length - 1]!;
}

function ceilToFiveMinutes(min: number): number {
  return Math.ceil(min / 5) * 5;
}

/**
 * Pure deterministic slot planner for one screen on one YYYY-MM-DD (Asia/Kolkata).
 * Enforces 5-minute start marks, screen staggering (09:00 + n*15 min),
 * 15 min ads + 20 min cleaning gap, no same-movie same-time within a theater,
 * and last start <= 23:30 IST.
 */
export function generateSlotsForScreenDay(params: {
  screen: GeneratorScreen;
  dateStr: string;
  movies: GeneratorMovie[];
  /** Tracks movie start minutes already scheduled in the same theater on this day. */
  theaterMovieStarts?: Map<string, Set<number>>;
}): PlannedShowSlot[] {
  const { screen, dateStr, movies, theaterMovieStarts } = params;
  if (movies.length === 0) return [];

  const sortedByPop = [...movies].sort((a, b) => b.popularity - a.popularity);
  const topImaxIds = new Set(sortedByPop.slice(0, 3).map((m) => m.id));
  const poolForScreen = screen.isImax
    ? sortedByPop.slice(0, Math.min(3, sortedByPop.length))
    : sortedByPop;

  const slots: PlannedShowSlot[] = [];
  const screenIndex =
    screen.screenIndex !== undefined ? screen.screenIndex : hashSeed(screen.id) % 4;
  let cursorMin = ceilToFiveMinutes(FIRST_START_MIN + (screenIndex % 4) * 15);
  let slotIdx = 0;

  while (cursorMin <= LAST_START_MIN) {
    cursorMin = ceilToFiveMinutes(cursorMin);
    if (cursorMin > LAST_START_MIN) break;

    const pickSeed = hashSeed(`${screen.id}:${dateStr}:${slotIdx}`);
    // Mix weighted picks with round-robin diversity so every movie gets showtimes.
    const preferred =
      slotIdx % 2 === 0
        ? pickWeightedMovie(poolForScreen, pickSeed)
        : poolForScreen[(hashSeed(screen.id) + slotIdx) % poolForScreen.length]!;

    // Avoid starting the same movie at the exact same minute on two screens of the same theater.
    let movie = preferred;
    if (theaterMovieStarts) {
      const candidates = [preferred, ...poolForScreen.filter((m) => m.id !== preferred.id)];
      const nonColliding = candidates.find((m) => !theaterMovieStarts.get(m.id)?.has(cursorMin));
      if (nonColliding) {
        movie = nonColliding;
      } else {
        while (cursorMin <= LAST_START_MIN && theaterMovieStarts.get(movie.id)?.has(cursorMin)) {
          cursorMin += 5;
        }
        if (cursorMin > LAST_START_MIN) break;
      }
      let startSet = theaterMovieStarts.get(movie.id);
      if (!startSet) {
        startSet = new Set<number>();
        theaterMovieStarts.set(movie.id, startSet);
      }
      startSet.add(cursorMin);
    }

    const hour = Math.floor(cursorMin / 60);
    const minute = cursorMin % 60;
    const startsAt = istTimeToDate(dateStr, hour, minute);
    const durationMin = movie.runtimeMin + ADS_BUFFER_MIN;
    const endsAt = new Date(startsAt.getTime() + durationMin * 60 * 1000);

    const format: ShowFormat =
      screen.isImax && topImaxIds.has(movie.id)
        ? 'IMAX'
        : slotIdx === 2 && hashSeed(`${screen.id}:3d`) % 4 === 0
          ? '3D'
          : '2D';

    const language =
      movie.languages.length > 0 ? movie.languages[slotIdx % movie.languages.length]! : 'English';

    slots.push({
      movieId: movie.id,
      screenId: screen.id,
      startsAt,
      endsAt,
      format,
      language,
    });

    cursorMin = ceilToFiveMinutes(cursorMin + durationMin + CLEANING_GAP_MIN);
    slotIdx += 1;
  }

  return slots;
}

function isExclusionViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === '23P01'
  );
}

export async function generateShows(options: {
  pool: Pool;
  cache?: CatalogCache;
  logger: Logger;
  daysAhead: number;
  startDate?: string;
  /** Optional test hook invoked before each slot insert (1-based index within the day). */
  beforeSlotInsert?: (info: {
    screenId: string;
    dateStr: string;
    slotIndex: number;
  }) => Promise<void> | void;
}): Promise<{ skipped: boolean; created: number }> {
  const {
    pool,
    cache,
    logger,
    daysAhead,
    startDate = getTodayIstDate(),
    beforeSlotInsert,
  } = options;

  let lockToken: string | null = null;
  if (cache) {
    lockToken = await cache.acquireLock(SHOW_GEN_LOCK_KEY, 600);
    if (!lockToken) {
      logger.info('Skipping show generation because another replica holds the lock');
      return { skipped: true, created: 0 };
    }
  }

  try {
    const movieRes = await pool.query<{
      id: string;
      runtime_min: number;
      popularity: string;
      languages: string[];
    }>(
      `SELECT id, runtime_min, popularity::text, languages
       FROM movies
       WHERE status = 'NOW_SHOWING'
       ORDER BY popularity DESC, id ASC`,
    );

    const movies: GeneratorMovie[] = movieRes.rows.map((r) => ({
      id: r.id,
      runtimeMin: r.runtime_min,
      popularity: Number(r.popularity),
      languages: r.languages,
    }));

    if (movies.length === 0) {
      logger.info('No NOW_SHOWING movies available for show generation');
      return { skipped: false, created: 0 };
    }

    const screenRes = await pool.query<{ id: string; name: string; theater_id: string }>(
      'SELECT id, name, theater_id FROM screens ORDER BY theater_id ASC, name ASC, id ASC',
    );
    const screenIndexByTheater = new Map<string, number>();
    const screens: GeneratorScreen[] = screenRes.rows.map((r) => {
      const idx = screenIndexByTheater.get(r.theater_id) ?? 0;
      screenIndexByTheater.set(r.theater_id, idx + 1);
      return {
        id: r.id,
        name: r.name,
        theaterId: r.theater_id,
        screenIndex: idx,
        isImax: r.name.toUpperCase().includes('IMAX'),
      };
    });

    let created = 0;

    for (let d = 0; d < daysAhead; d++) {
      const dateStr = addDaysToDate(startDate, d);
      const { start, end } = getIstDayBounds(dateStr);
      const theaterStartsByTheater = new Map<string, Map<string, Set<number>>>();

      for (const screen of screens) {
        const theaterKey = screen.theaterId ?? screen.id;
        let theaterMovieStarts = theaterStartsByTheater.get(theaterKey);
        if (!theaterMovieStarts) {
          theaterMovieStarts = new Map<string, Set<number>>();
          theaterStartsByTheater.set(theaterKey, theaterMovieStarts);
        }

        const planned = generateSlotsForScreenDay({
          screen,
          dateStr,
          movies,
          theaterMovieStarts,
        });

        // Insert an entire (screen, day) atomically inside one transaction so a
        // crash or error mid-day never leaves a half-filled schedule behind.
        // Savepoints isolate 23P01 overlap conflicts without aborting the transaction.
        const dayCreated = await withTransaction(pool, async (client) => {
          const check = await client.query<{ exists: boolean }>(
            `SELECT EXISTS (
               SELECT 1 FROM shows
               WHERE screen_id = $1 AND starts_at >= $2 AND starts_at < $3
             ) AS exists`,
            [screen.id, start, end],
          );
          if (check.rows[0]?.exists) {
            return 0;
          }

          let inserted = 0;
          for (let i = 0; i < planned.length; i++) {
            const slot = planned[i]!;
            if (beforeSlotInsert) {
              await beforeSlotInsert({ screenId: screen.id, dateStr, slotIndex: i + 1 });
            }

            const sp = `sp_slot_${i}`;
            await client.query(`SAVEPOINT ${sp}`);
            try {
              await client.query(
                `INSERT INTO shows (id, movie_id, screen_id, starts_at, ends_at, format, language, status)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, 'SCHEDULED')`,
                [
                  uuidv7(),
                  slot.movieId,
                  slot.screenId,
                  slot.startsAt,
                  slot.endsAt,
                  slot.format,
                  slot.language,
                ],
              );
              await client.query(`RELEASE SAVEPOINT ${sp}`);
              inserted += 1;
            } catch (err) {
              if (isExclusionViolation(err)) {
                await client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
                await client.query(`RELEASE SAVEPOINT ${sp}`);
                continue;
              }
              throw err;
            }
          }
          return inserted;
        });

        created += dayCreated;
      }
    }

    if (cache && created > 0) {
      await Promise.all([cache.invalidate('shows'), cache.invalidate('movies')]);
    }

    logger.info({ created, daysAhead, screens: screens.length }, 'Show generation completed');
    return { skipped: false, created };
  } finally {
    if (cache && lockToken) {
      await cache.releaseLock(SHOW_GEN_LOCK_KEY, lockToken);
    }
  }
}
