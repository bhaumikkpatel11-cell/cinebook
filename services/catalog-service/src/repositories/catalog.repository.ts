import type {
  AdminMovieInput,
  AdminScreenInput,
  AdminShowInput,
  AdminTheaterInput,
  City,
  InternalShowDetail,
  MovieDetail,
  MovieListQuery,
  MovieSource,
  MovieStatus,
  MovieSummary,
  ScreenLayout,
  ShowDetail,
  ShowFormat,
  ShowStatus,
  TheaterShows,
} from '@cinebook/contracts/catalog';
import type { Pool } from '@cinebook/db';
import { computeShowTiers } from '../pricing.js';
import { getIstDayBounds } from '../time.js';

export interface MovieCursor {
  p: number;
  id: string;
}

export function encodeMovieCursor(cursor: MovieCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeMovieCursor(raw: string): MovieCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as {
      p?: unknown;
      id?: unknown;
    };
    if (
      typeof parsed.p === 'number' &&
      Number.isFinite(parsed.p) &&
      typeof parsed.id === 'string'
    ) {
      return { p: parsed.p, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

interface MovieRow {
  id: string;
  tmdb_id: number | null;
  title: string;
  overview: string | null;
  runtime_min: number;
  release_date: Date | string | null;
  certification: string | null;
  languages: string[];
  genres: string[];
  poster_path: string | null;
  backdrop_path: string | null;
  rating: string | null;
  popularity: string;
  trailer_youtube_key: string | null;
  status: MovieStatus;
  source: MovieSource;
  version: number;
  created_at: Date;
  updated_at: Date;
}

function buildImageUrl(base: string, size: string, filePath: string | null): string | null {
  if (!filePath) return null;
  if (filePath.startsWith('http://') || filePath.startsWith('https://')) return filePath;
  const cleanBase = base.replace(/\/+$/, '');
  const cleanPath = filePath.startsWith('/') ? filePath : `/${filePath}`;
  return `${cleanBase}/${size}${cleanPath}`;
}

function formatDateOnly(value: Date | string | null): string | null {
  if (!value) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  return value.toISOString().slice(0, 10);
}

function toMovieSummary(row: MovieRow, imageBase: string): MovieSummary {
  return {
    id: row.id,
    tmdbId: row.tmdb_id,
    title: row.title,
    runtimeMin: row.runtime_min,
    releaseDate: formatDateOnly(row.release_date),
    certification: row.certification,
    languages: row.languages,
    genres: row.genres,
    posterUrl: buildImageUrl(imageBase, 'w500', row.poster_path),
    rating: row.rating !== null ? Number(row.rating) : null,
    popularity: Number(row.popularity),
    status: row.status,
    source: row.source,
  };
}

function toMovieDetail(row: MovieRow, imageBase: string): MovieDetail {
  return {
    ...toMovieSummary(row, imageBase),
    overview: row.overview,
    backdropUrl: buildImageUrl(imageBase, 'w1280', row.backdrop_path),
    trailerYoutubeKey: row.trailer_youtube_key,
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

interface ShowJoinRow {
  id: string;
  starts_at: Date;
  ends_at: Date;
  format: ShowFormat;
  language: string;
  status: ShowStatus;
  version: number;
  movie_id: string;
  movie_title: string;
  movie_runtime_min: number;
  movie_certification: string | null;
  movie_poster_path: string | null;
  theater_id: string;
  theater_name: string;
  theater_address: string;
  city_slug: string;
  city_name: string;
  screen_id: string;
  screen_name: string;
  screen_capacity: number;
  screen_layout: ScreenLayout;
  screen_version: number;
}

let activeCatalogRepo: ReturnType<typeof createCatalogRepository> | null = null;

export function getActiveCatalogRepository() {
  return activeCatalogRepo;
}

export function createCatalogRepository(pool: Pool, imageBase: string) {
  const repo = {
    async listCities(): Promise<City[]> {
      const res = await pool.query<City>(
        'SELECT id, slug, name, state FROM cities ORDER BY name ASC',
      );
      return res.rows;
    },

    async listMovies(query: MovieListQuery, cursor: MovieCursor | null) {
      const conditions: string[] = ['m.status = $1'];
      const values: unknown[] = [query.status];
      let idx = 2;

      if (query.city) {
        conditions.push(
          `EXISTS (
             SELECT 1
             FROM shows s
             JOIN screens sc ON sc.id = s.screen_id
             JOIN theaters t ON t.id = sc.theater_id
             JOIN cities c ON c.id = t.city_id
             WHERE s.movie_id = m.id
               AND c.slug = $${idx}
               AND s.status = 'SCHEDULED'
               AND s.starts_at >= now()
               AND s.starts_at < now() + interval '7 days'
           )`,
        );
        values.push(query.city.toLowerCase());
        idx += 1;
      }

      if (query.genre) {
        conditions.push(`m.genres @> ARRAY[$${idx}]::text[]`);
        values.push(query.genre);
        idx += 1;
      }

      if (query.q) {
        conditions.push(`(m.title % $${idx} OR m.title ILIKE '%' || $${idx} || '%')`);
        values.push(query.q);
        idx += 1;
      }

      if (cursor) {
        conditions.push(
          `(m.popularity < $${idx}::numeric OR (m.popularity = $${idx}::numeric AND m.id > $${idx + 1}::uuid))`,
        );
        values.push(cursor.p, cursor.id);
        idx += 2;
      }

      const fetchLimit = query.limit + 1;
      values.push(fetchLimit);

      const sql = `
        SELECT m.*
        FROM movies m
        WHERE ${conditions.join(' AND ')}
        ORDER BY m.popularity DESC, m.id ASC
        LIMIT $${idx}
      `;

      const res = await pool.query<MovieRow>(sql, values);
      const hasMore = res.rows.length > query.limit;
      const pageRows = hasMore ? res.rows.slice(0, query.limit) : res.rows;
      const items = pageRows.map((row) => toMovieSummary(row, imageBase));
      const last = pageRows[pageRows.length - 1];
      const nextCursor =
        hasMore && last ? encodeMovieCursor({ p: Number(last.popularity), id: last.id }) : null;

      return { items, nextCursor };
    },

    async getMovieById(id: string): Promise<MovieDetail | null> {
      const res = await pool.query<MovieRow>('SELECT * FROM movies WHERE id = $1', [id]);
      const row = res.rows[0];
      return row ? toMovieDetail(row, imageBase) : null;
    },

    async listMovieShowsByCityAndDate(
      movieId: string,
      citySlug: string,
      dateStr: string,
    ): Promise<TheaterShows[]> {
      const { start, end } = getIstDayBounds(dateStr);
      const res = await pool.query<{
        theater_id: string;
        theater_name: string;
        theater_address: string;
        theater_amenities: string[];
        show_id: string;
        starts_at: Date;
        format: ShowFormat;
        language: string;
        screen_name: string;
      }>(
        `SELECT
           t.id AS theater_id,
           t.name AS theater_name,
           t.address AS theater_address,
           t.amenities AS theater_amenities,
           s.id AS show_id,
           s.starts_at,
           s.format,
           s.language,
           sc.name AS screen_name
         FROM shows s
         JOIN screens sc ON sc.id = s.screen_id
         JOIN theaters t ON t.id = sc.theater_id
         JOIN cities c ON c.id = t.city_id
         WHERE s.movie_id = $1
           AND c.slug = $2
           AND s.status = 'SCHEDULED'
           AND s.starts_at >= $3
           AND s.starts_at < $4
         ORDER BY t.name ASC, s.starts_at ASC`,
        [movieId, citySlug.toLowerCase(), start, end],
      );

      const byTheater = new Map<string, TheaterShows>();
      for (const row of res.rows) {
        let group = byTheater.get(row.theater_id);
        if (!group) {
          group = {
            theater: {
              id: row.theater_id,
              name: row.theater_name,
              address: row.theater_address,
              amenities: row.theater_amenities,
            },
            shows: [],
          };
          byTheater.set(row.theater_id, group);
        }
        group.shows.push({
          id: row.show_id,
          startsAt: row.starts_at.toISOString(),
          format: row.format,
          language: row.language,
          screenName: row.screen_name,
        });
      }

      return Array.from(byTheater.values());
    },

    async getShowById(
      id: string,
      includeInternal = false,
    ): Promise<InternalShowDetail | ShowDetail | null> {
      const res = await pool.query<ShowJoinRow>(
        `SELECT
           s.id, s.starts_at, s.ends_at, s.format, s.language, s.status, s.version,
           m.id AS movie_id, m.title AS movie_title, m.runtime_min AS movie_runtime_min,
           m.certification AS movie_certification, m.poster_path AS movie_poster_path,
           t.id AS theater_id, t.name AS theater_name, t.address AS theater_address,
           c.slug AS city_slug, c.name AS city_name,
           sc.id AS screen_id, sc.name AS screen_name, sc.capacity AS screen_capacity,
           sc.layout AS screen_layout, sc.version AS screen_version
         FROM shows s
         JOIN movies m ON m.id = s.movie_id
         JOIN screens sc ON sc.id = s.screen_id
         JOIN theaters t ON t.id = sc.theater_id
         JOIN cities c ON c.id = t.city_id
         WHERE s.id = $1`,
        [id],
      );

      const row = res.rows[0];
      if (!row) return null;

      const base: ShowDetail = {
        id: row.id,
        startsAt: row.starts_at.toISOString(),
        endsAt: row.ends_at.toISOString(),
        format: row.format,
        language: row.language,
        version: row.version,
        movie: {
          id: row.movie_id,
          title: row.movie_title,
          runtimeMin: row.movie_runtime_min,
          certification: row.movie_certification,
          posterUrl: buildImageUrl(imageBase, 'w500', row.movie_poster_path),
        },
        theater: {
          id: row.theater_id,
          name: row.theater_name,
          address: row.theater_address,
          citySlug: row.city_slug,
          cityName: row.city_name,
        },
        screen: {
          id: row.screen_id,
          name: row.screen_name,
          capacity: row.screen_capacity,
          layout: row.screen_layout,
        },
        tiers: computeShowTiers(row.screen_layout, row.format),
      };

      if (includeInternal) {
        return {
          ...base,
          status: row.status,
          layoutVersion: row.screen_version,
        };
      }
      return base;
    },

    // --- Admin CRUD ---
    async createMovie(id: string, input: AdminMovieInput): Promise<MovieDetail> {
      const res = await pool.query<MovieRow>(
        `INSERT INTO movies (
           id, tmdb_id, title, overview, runtime_min, release_date, certification,
           languages, genres, poster_path, backdrop_path, rating, popularity,
           trailer_youtube_key, status, source
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11, $12, $13,
           $14, $15, 'ADMIN'
         )
         RETURNING *`,
        [
          id,
          input.tmdbId ?? null,
          input.title,
          input.overview ?? null,
          input.runtimeMin,
          input.releaseDate ?? null,
          input.certification ?? null,
          input.languages,
          input.genres,
          input.posterPath ?? null,
          input.backdropPath ?? null,
          input.rating ?? null,
          input.popularity,
          input.trailerYoutubeKey ?? null,
          input.status,
        ],
      );
      return toMovieDetail(res.rows[0]!, imageBase);
    },

    async updateMovie(
      id: string,
      version: number,
      patch: Partial<AdminMovieInput>,
    ): Promise<MovieDetail | 'VERSION_CONFLICT' | 'NOT_FOUND'> {
      const sets: string[] = ['version = version + 1', 'updated_at = now()'];
      const values: unknown[] = [id, version];
      let idx = 3;

      const map: Array<[keyof AdminMovieInput, string]> = [
        ['tmdbId', 'tmdb_id'],
        ['title', 'title'],
        ['overview', 'overview'],
        ['runtimeMin', 'runtime_min'],
        ['releaseDate', 'release_date'],
        ['certification', 'certification'],
        ['languages', 'languages'],
        ['genres', 'genres'],
        ['posterPath', 'poster_path'],
        ['backdropPath', 'backdrop_path'],
        ['rating', 'rating'],
        ['popularity', 'popularity'],
        ['trailerYoutubeKey', 'trailer_youtube_key'],
        ['status', 'status'],
      ];

      for (const [key, col] of map) {
        if (patch[key] !== undefined) {
          sets.push(`${col} = $${idx}`);
          values.push(patch[key]);
          idx += 1;
        }
      }

      const res = await pool.query<MovieRow>(
        `UPDATE movies SET ${sets.join(', ')} WHERE id = $1 AND version = $2 RETURNING *`,
        values,
      );
      if (res.rows[0]) {
        return toMovieDetail(res.rows[0], imageBase);
      }
      const exists = await pool.query('SELECT 1 FROM movies WHERE id = $1', [id]);
      return exists.rowCount ? 'VERSION_CONFLICT' : 'NOT_FOUND';
    },

    async deleteMovie(
      id: string,
      version: number,
    ): Promise<'OK' | 'VERSION_CONFLICT' | 'NOT_FOUND'> {
      const res = await pool.query('DELETE FROM movies WHERE id = $1 AND version = $2', [
        id,
        version,
      ]);
      if (res.rowCount) return 'OK';
      const exists = await pool.query('SELECT 1 FROM movies WHERE id = $1', [id]);
      return exists.rowCount ? 'VERSION_CONFLICT' : 'NOT_FOUND';
    },

    async createTheater(id: string, input: AdminTheaterInput) {
      const res = await pool.query(
        `INSERT INTO theaters (id, city_id, slug, name, address, amenities)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, city_id AS "cityId", slug, name, address, amenities, version, created_at AS "createdAt", updated_at AS "updatedAt"`,
        [id, input.cityId, input.slug, input.name, input.address, input.amenities],
      );
      return res.rows[0];
    },

    async updateTheater(id: string, version: number, patch: Partial<AdminTheaterInput>) {
      const sets: string[] = ['version = version + 1', 'updated_at = now()'];
      const values: unknown[] = [id, version];
      let idx = 3;

      const map: Array<[keyof AdminTheaterInput, string]> = [
        ['cityId', 'city_id'],
        ['slug', 'slug'],
        ['name', 'name'],
        ['address', 'address'],
        ['amenities', 'amenities'],
      ];
      for (const [key, col] of map) {
        if (patch[key] !== undefined) {
          sets.push(`${col} = $${idx}`);
          values.push(patch[key]);
          idx += 1;
        }
      }

      const res = await pool.query(
        `UPDATE theaters SET ${sets.join(', ')} WHERE id = $1 AND version = $2
         RETURNING id, city_id AS "cityId", slug, name, address, amenities, version, created_at AS "createdAt", updated_at AS "updatedAt"`,
        values,
      );
      if (res.rows[0]) return res.rows[0];
      const exists = await pool.query('SELECT 1 FROM theaters WHERE id = $1', [id]);
      return exists.rowCount ? ('VERSION_CONFLICT' as const) : ('NOT_FOUND' as const);
    },

    async deleteTheater(
      id: string,
      version: number,
    ): Promise<'OK' | 'VERSION_CONFLICT' | 'NOT_FOUND'> {
      const res = await pool.query('DELETE FROM theaters WHERE id = $1 AND version = $2', [
        id,
        version,
      ]);
      if (res.rowCount) return 'OK';
      const exists = await pool.query('SELECT 1 FROM theaters WHERE id = $1', [id]);
      return exists.rowCount ? 'VERSION_CONFLICT' : 'NOT_FOUND';
    },

    async createScreen(id: string, input: AdminScreenInput, capacity: number) {
      const res = await pool.query(
        `INSERT INTO screens (id, theater_id, name, layout, capacity)
         VALUES ($1, $2, $3, $4::jsonb, $5)
         RETURNING id, theater_id AS "theaterId", name, layout, capacity, version, created_at AS "createdAt", updated_at AS "updatedAt"`,
        [id, input.theaterId, input.name, JSON.stringify(input.layout), capacity],
      );
      return res.rows[0];
    },

    async updateScreen(
      id: string,
      version: number,
      patch: Partial<AdminScreenInput> & { capacity?: number },
    ) {
      const sets: string[] = ['version = version + 1', 'updated_at = now()'];
      const values: unknown[] = [id, version];
      let idx = 3;

      if (patch.theaterId !== undefined) {
        sets.push(`theater_id = $${idx++}`);
        values.push(patch.theaterId);
      }
      if (patch.name !== undefined) {
        sets.push(`name = $${idx++}`);
        values.push(patch.name);
      }
      if (patch.layout !== undefined) {
        sets.push(`layout = $${idx++}::jsonb`);
        values.push(JSON.stringify(patch.layout));
      }
      if (patch.capacity !== undefined) {
        sets.push(`capacity = $${idx++}`);
        values.push(patch.capacity);
      }

      const res = await pool.query(
        `UPDATE screens SET ${sets.join(', ')} WHERE id = $1 AND version = $2
         RETURNING id, theater_id AS "theaterId", name, layout, capacity, version, created_at AS "createdAt", updated_at AS "updatedAt"`,
        values,
      );
      if (res.rows[0]) return res.rows[0];
      const exists = await pool.query('SELECT 1 FROM screens WHERE id = $1', [id]);
      return exists.rowCount ? ('VERSION_CONFLICT' as const) : ('NOT_FOUND' as const);
    },

    async deleteScreen(
      id: string,
      version: number,
    ): Promise<'OK' | 'VERSION_CONFLICT' | 'NOT_FOUND'> {
      const res = await pool.query('DELETE FROM screens WHERE id = $1 AND version = $2', [
        id,
        version,
      ]);
      if (res.rowCount) return 'OK';
      const exists = await pool.query('SELECT 1 FROM screens WHERE id = $1', [id]);
      return exists.rowCount ? 'VERSION_CONFLICT' : 'NOT_FOUND';
    },

    async getMovieRuntime(movieId: string): Promise<number | null> {
      const res = await pool.query<{ runtime_min: number }>(
        'SELECT runtime_min FROM movies WHERE id = $1',
        [movieId],
      );
      return res.rows[0]?.runtime_min ?? null;
    },

    async getShowRaw(id: string) {
      const res = await pool.query<{
        id: string;
        movie_id: string;
        screen_id: string;
        starts_at: Date;
        ends_at: Date;
        format: ShowFormat;
        language: string;
        status: ShowStatus;
        version: number;
      }>(
        'SELECT id, movie_id, screen_id, starts_at, ends_at, format, language, status, version FROM shows WHERE id = $1',
        [id],
      );
      return res.rows[0] ?? null;
    },

    async createShow(id: string, input: AdminShowInput, endsAt: Date) {
      const res = await pool.query(
        `INSERT INTO shows (id, movie_id, screen_id, starts_at, ends_at, format, language, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'SCHEDULED')
         RETURNING id, movie_id AS "movieId", screen_id AS "screenId", starts_at AS "startsAt", ends_at AS "endsAt", format, language, status, version`,
        [
          id,
          input.movieId,
          input.screenId,
          new Date(input.startsAt),
          endsAt,
          input.format,
          input.language,
        ],
      );
      return res.rows[0];
    },

    async updateShow(
      id: string,
      version: number,
      patch: {
        movieId?: string;
        screenId?: string;
        startsAt?: Date;
        endsAt?: Date;
        format?: ShowFormat;
        language?: string;
        status?: ShowStatus;
      },
    ) {
      const sets: string[] = ['version = version + 1', 'updated_at = now()'];
      const values: unknown[] = [id, version];
      let idx = 3;

      if (patch.movieId !== undefined) {
        sets.push(`movie_id = $${idx++}`);
        values.push(patch.movieId);
      }
      if (patch.screenId !== undefined) {
        sets.push(`screen_id = $${idx++}`);
        values.push(patch.screenId);
      }
      if (patch.startsAt !== undefined) {
        sets.push(`starts_at = $${idx++}`);
        values.push(patch.startsAt);
      }
      if (patch.endsAt !== undefined) {
        sets.push(`ends_at = $${idx++}`);
        values.push(patch.endsAt);
      }
      if (patch.format !== undefined) {
        sets.push(`format = $${idx++}`);
        values.push(patch.format);
      }
      if (patch.language !== undefined) {
        sets.push(`language = $${idx++}`);
        values.push(patch.language);
      }
      if (patch.status !== undefined) {
        sets.push(`status = $${idx++}`);
        values.push(patch.status);
      }

      const res = await pool.query(
        `UPDATE shows SET ${sets.join(', ')} WHERE id = $1 AND version = $2
         RETURNING id, movie_id AS "movieId", screen_id AS "screenId", starts_at AS "startsAt", ends_at AS "endsAt", format, language, status, version`,
        values,
      );
      if (res.rows[0]) return res.rows[0];
      const exists = await pool.query('SELECT 1 FROM shows WHERE id = $1', [id]);
      return exists.rowCount ? ('VERSION_CONFLICT' as const) : ('NOT_FOUND' as const);
    },

    async cancelShow(id: string, version: number) {
      const res = await pool.query(
        `UPDATE shows
         SET status = 'CANCELLED', version = version + 1, updated_at = now()
         WHERE id = $1 AND version = $2
         RETURNING id, status, version`,
        [id, version],
      );
      if (res.rows[0]) return res.rows[0];
      const exists = await pool.query('SELECT 1 FROM shows WHERE id = $1', [id]);
      return exists.rowCount ? ('VERSION_CONFLICT' as const) : ('NOT_FOUND' as const);
    },

    // --- Admin read listings ---
    async listAdminShows(params: {
      date?: string;
      theaterId?: string;
      cursor?: string;
      limit?: number;
    }) {
      const limit = Math.min(Math.max(params.limit ?? 50, 1), 100);
      const clauses: string[] = [];
      const values: unknown[] = [];

      if (params.date) {
        const { start, end } = getIstDayBounds(params.date);
        values.push(start, end);
        clauses.push(`s.starts_at >= $${values.length - 1} AND s.starts_at < $${values.length}`);
      }
      if (params.theaterId) {
        values.push(params.theaterId);
        clauses.push(`t.id = $${values.length}::uuid`);
      }
      if (params.cursor) {
        try {
          const decoded = JSON.parse(Buffer.from(params.cursor, 'base64url').toString('utf8')) as {
            s?: string;
            id?: string;
          };
          if (typeof decoded.s === 'string' && typeof decoded.id === 'string') {
            values.push(new Date(decoded.s), decoded.id);
            clauses.push(
              `(s.starts_at, s.id) > ($${values.length - 1}::timestamptz, $${values.length}::uuid)`,
            );
          }
        } catch {
          // Ignore malformed cursor.
        }
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      values.push(limit + 1);

      const res = await pool.query<{
        id: string;
        starts_at: Date;
        ends_at: Date;
        format: ShowFormat;
        language: string;
        status: ShowStatus;
        version: number;
        movie_id: string;
        movie_title: string;
        theater_id: string;
        theater_name: string;
        city_name: string;
        screen_id: string;
        screen_name: string;
        screen_capacity: number;
      }>(
        `SELECT
           s.id, s.starts_at, s.ends_at, s.format, s.language, s.status, s.version,
           m.id AS movie_id, m.title AS movie_title,
           t.id AS theater_id, t.name AS theater_name,
           c.name AS city_name,
           sc.id AS screen_id, sc.name AS screen_name, sc.capacity AS screen_capacity
         FROM shows s
         JOIN movies m ON m.id = s.movie_id
         JOIN screens sc ON sc.id = s.screen_id
         JOIN theaters t ON t.id = sc.theater_id
         JOIN cities c ON c.id = t.city_id
         ${whereSql}
         ORDER BY s.starts_at ASC, s.id ASC
         LIMIT $${values.length}`,
        values,
      );

      const hasMore = res.rows.length > limit;
      const page = hasMore ? res.rows.slice(0, limit) : res.rows;
      const last = page[page.length - 1];
      return {
        items: page.map((r) => ({
          id: r.id,
          startsAt: r.starts_at.toISOString(),
          endsAt: r.ends_at.toISOString(),
          format: r.format,
          language: r.language,
          status: r.status,
          version: r.version,
          movieId: r.movie_id,
          movieTitle: r.movie_title,
          theaterId: r.theater_id,
          theaterName: r.theater_name,
          cityName: r.city_name,
          screenId: r.screen_id,
          screenName: r.screen_name,
          screenCapacity: r.screen_capacity,
        })),
        nextCursor:
          hasMore && last
            ? Buffer.from(
                JSON.stringify({ s: last.starts_at.toISOString(), id: last.id }),
                'utf8',
              ).toString('base64url')
            : null,
      };
    },

    async listAdminMovies(params: { cursor?: string; limit?: number }) {
      const limit = Math.min(Math.max(params.limit ?? 50, 1), 100);
      const clauses: string[] = [];
      const values: unknown[] = [];
      const cursor = params.cursor ? decodeMovieCursor(params.cursor) : null;
      if (cursor) {
        values.push(cursor.p, cursor.id);
        clauses.push(
          `(m.popularity < $${values.length - 1}::numeric OR (m.popularity = $${values.length - 1}::numeric AND m.id > $${values.length}::uuid))`,
        );
      }
      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      values.push(limit + 1);

      const res = await pool.query<MovieRow>(
        `SELECT m.*
         FROM movies m
         ${whereSql}
         ORDER BY m.popularity DESC, m.id ASC
         LIMIT $${values.length}`,
        values,
      );
      const hasMore = res.rows.length > limit;
      const page = hasMore ? res.rows.slice(0, limit) : res.rows;
      const last = page[page.length - 1];
      return {
        items: page.map((r) => toMovieDetail(r, imageBase)),
        nextCursor:
          hasMore && last ? encodeMovieCursor({ p: Number(last.popularity), id: last.id }) : null,
      };
    },

    async listAdminTheatersWithScreens() {
      const [theatersRes, screensRes] = await Promise.all([
        pool.query<{
          id: string;
          city_id: string;
          city_name: string;
          city_slug: string;
          slug: string;
          name: string;
          address: string;
          amenities: string[];
          version: number;
        }>(
          `SELECT t.id, t.city_id, c.name AS city_name, c.slug AS city_slug,
                  t.slug, t.name, t.address, t.amenities, t.version
           FROM theaters t
           JOIN cities c ON c.id = t.city_id
           ORDER BY c.name ASC, t.name ASC`,
        ),
        pool.query<{
          id: string;
          theater_id: string;
          name: string;
          capacity: number;
          layout: ScreenLayout;
          version: number;
        }>(
          `SELECT id, theater_id, name, capacity, layout, version
           FROM screens
           ORDER BY name ASC`,
        ),
      ]);

      const screensByTheater = new Map<
        string,
        Array<{ id: string; name: string; capacity: number; layout: ScreenLayout; version: number }>
      >();
      for (const s of screensRes.rows) {
        const list = screensByTheater.get(s.theater_id) ?? [];
        list.push({
          id: s.id,
          name: s.name,
          capacity: s.capacity,
          layout: s.layout,
          version: s.version,
        });
        screensByTheater.set(s.theater_id, list);
      }

      return theatersRes.rows.map((t) => ({
        id: t.id,
        cityId: t.city_id,
        cityName: t.city_name,
        citySlug: t.city_slug,
        slug: t.slug,
        name: t.name,
        address: t.address,
        amenities: t.amenities,
        version: t.version,
        screens: screensByTheater.get(t.id) ?? [],
      }));
    },
  };
  activeCatalogRepo = repo;
  return repo;
}

export type CatalogRepository = ReturnType<typeof createCatalogRepository>;
