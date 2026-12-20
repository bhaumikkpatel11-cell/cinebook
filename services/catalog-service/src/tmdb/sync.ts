import type { Pool } from '@cinebook/db';
import type { Logger } from '@cinebook/logger';
import { uuidv7 } from 'uuidv7';
import type { CatalogCache } from '../cache/index.js';
import { createTmdbClient } from './client.js';
import { mapTmdbMovie, type MappedTmdbMovie } from './mapper.js';

export const TMDB_SYNC_LOCK_KEY = 'lock:tmdb-sync';

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await fn(items[idx]!);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

export interface SyncTmdbOptions {
  pool: Pool;
  cache: CatalogCache;
  logger: Logger;
  token: string;
  region?: string;
  baseUrl?: string;
  concurrency?: number;
}

export interface SyncTmdbResult {
  skipped: boolean;
  upserted: number;
  archived: number;
  titles: string[];
}

export async function syncTmdbMovies(options: SyncTmdbOptions): Promise<SyncTmdbResult> {
  const { pool, cache, logger, token, region = 'IN', baseUrl, concurrency = 4 } = options;

  const lockToken = await cache.acquireLock(TMDB_SYNC_LOCK_KEY, 600);
  if (!lockToken) {
    logger.info('Skipping TMDB sync because another replica holds the lock');
    return { skipped: true, upserted: 0, archived: 0, titles: [] };
  }

  try {
    const client = createTmdbClient({ token, region, baseUrl });
    const statusById = new Map<number, 'NOW_SHOWING' | 'UPCOMING'>();

    for (const page of [1, 2]) {
      const [nowPlaying, upcoming] = await Promise.all([
        client.getNowPlaying(page),
        client.getUpcoming(page),
      ]);
      for (const m of upcoming.results ?? []) {
        if (!statusById.has(m.id)) {
          statusById.set(m.id, 'UPCOMING');
        }
      }
      // Prefer NOW_SHOWING if a movie appears in both lists.
      for (const m of nowPlaying.results ?? []) {
        statusById.set(m.id, 'NOW_SHOWING');
      }
    }

    const entries = Array.from(statusById.entries());
    const mapped = await mapWithConcurrency(entries, concurrency, async ([tmdbId, status]) => {
      const detail = await client.getMovieDetail(tmdbId);
      return mapTmdbMovie(detail, status, region);
    });

    const validMovies = mapped.filter((m): m is MappedTmdbMovie => m !== null);
    const activeIds = validMovies.map((m) => m.tmdbId);

    for (const m of validMovies) {
      await pool.query(
        `INSERT INTO movies (
          id, tmdb_id, title, overview, runtime_min, release_date, certification,
          languages, genres, poster_path, backdrop_path, rating, popularity,
          trailer_youtube_key, status, source
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12, $13,
          $14, $15, 'TMDB'
        )
        ON CONFLICT (tmdb_id) DO UPDATE SET
          title = EXCLUDED.title,
          overview = EXCLUDED.overview,
          runtime_min = EXCLUDED.runtime_min,
          release_date = EXCLUDED.release_date,
          certification = EXCLUDED.certification,
          languages = EXCLUDED.languages,
          genres = EXCLUDED.genres,
          poster_path = EXCLUDED.poster_path,
          backdrop_path = EXCLUDED.backdrop_path,
          rating = EXCLUDED.rating,
          popularity = EXCLUDED.popularity,
          trailer_youtube_key = EXCLUDED.trailer_youtube_key,
          status = EXCLUDED.status,
          source = 'TMDB',
          updated_at = now()`,
        [
          uuidv7(),
          m.tmdbId,
          m.title,
          m.overview,
          m.runtimeMin,
          m.releaseDate,
          m.certification,
          m.languages,
          m.genres,
          m.posterPath,
          m.backdropPath,
          m.rating,
          m.popularity,
          m.trailerYoutubeKey,
          m.status,
        ],
      );
    }

    let archived = 0;
    if (activeIds.length > 0) {
      const archiveRes = await pool.query(
        `UPDATE movies
         SET status = 'ARCHIVED', updated_at = now()
         WHERE source = 'TMDB'
           AND status <> 'ARCHIVED'
           AND NOT (tmdb_id = ANY($1::int[]))`,
        [activeIds],
      );
      archived = archiveRes.rowCount ?? 0;

      // Once at least 8 real TMDB movies are NOW_SHOWING, archive synthetic fallback entries.
      const nowShowingRes = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM movies
         WHERE source = 'TMDB' AND status = 'NOW_SHOWING'`,
      );
      if (Number(nowShowingRes.rows[0]?.count ?? '0') >= 8) {
        const fallbackArchiveRes = await pool.query(
          `UPDATE movies
           SET status = 'ARCHIVED', updated_at = now()
           WHERE source = 'FALLBACK' AND status <> 'ARCHIVED'`,
        );
        archived += fallbackArchiveRes.rowCount ?? 0;
      }
    }

    await cache.invalidate('movies');
    logger.info({ upserted: validMovies.length, archived }, 'TMDB sync completed');

    return {
      skipped: false,
      upserted: validMovies.length,
      archived,
      titles: validMovies.map((m) => m.title),
    };
  } finally {
    await cache.releaseLock(TMDB_SYNC_LOCK_KEY, lockToken);
  }
}
