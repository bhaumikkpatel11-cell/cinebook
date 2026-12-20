import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@cinebook/logger';
import { createRedis, type RedisClient } from '@cinebook/redis';
import {
  createTestDb,
  startPostgres,
  startRedis,
  type StartedContainer,
  type TestDb,
} from '@cinebook/testing';
import request from 'supertest';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCatalogApp } from '../src/app.js';
import { createCatalogCache, type CatalogCache } from '../src/cache/index.js';
import { createCatalogRepository } from '../src/repositories/catalog.repository.js';
import { seedCatalogInfra, seedFallbackMovies } from '../src/seed/seed.js';
import { createCatalogService } from '../src/services/catalog.service.js';
import { generateShows } from '../src/shows/generator.js';
import { addDaysToDate, getTodayIstDate } from '../src/time.js';
import { syncTmdbMovies } from '../src/tmdb/sync.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '../migrations');
const INTERNAL_TOKEN = 'catalog-test-internal-token-123';

function silentLogger() {
  return createLogger({
    service: 'catalog-test',
    level: 'silent',
    destination: new Writable({
      write(_c, _e, cb) {
        cb();
      },
    }),
  });
}

describe('@cinebook/catalog-service integration', () => {
  let pgContainer: StartedContainer;
  let redisContainer: StartedContainer;
  let testDb: TestDb;
  let redis: RedisClient;
  let cache: CatalogCache;
  let app: ReturnType<typeof createCatalogApp>;
  let redisStopped = false;
  const logger = silentLogger();

  beforeAll(async () => {
    [pgContainer, redisContainer] = await Promise.all([startPostgres(), startRedis()]);
    testDb = await createTestDb(pgContainer.url, migrationsDir);
    redis = createRedis(redisContainer.url, {
      name: 'catalog-integration-test',
      enableOfflineQueue: false,
      commandTimeout: 250,
    });
    cache = createCatalogCache({ redis, logger, ttlSec: 300 });
    const repo = createCatalogRepository(testDb.pool, 'https://image.tmdb.org/t/p');
    const catalogService = createCatalogService({ repo, cache });

    app = createCatalogApp({
      logger,
      pool: testDb.pool,
      redis,
      catalogService,
      internalToken: INTERNAL_TOKEN,
    });
  });

  beforeEach(async () => {
    await testDb.pool.query('TRUNCATE TABLE shows, screens, theaters, movies, cities CASCADE');
    if (!redisStopped) {
      await redis.flushall();
    }
  });

  afterAll(async () => {
    if (redisStopped) {
      redis?.disconnect();
    } else {
      await redis?.quit();
    }
    await testDb?.drop();
    await pgContainer?.stop();
    if (!redisStopped) {
      await redisContainer?.stop();
    }
  });

  async function seedFullFallback() {
    await seedCatalogInfra(testDb.pool);
    const movies = await seedFallbackMovies(testDb.pool);
    const gen = await generateShows({ pool: testDb.pool, cache, logger, daysAhead: 7 });
    return { movies, gen };
  }

  it('1. seed twice is idempotent with identical row counts', async () => {
    await seedCatalogInfra(testDb.pool);
    await seedFallbackMovies(testDb.pool);

    const countRows = async () => {
      const res = await testDb.pool.query<{
        cities: string;
        theaters: string;
        screens: string;
        movies: string;
      }>(`
        SELECT
          (SELECT count(*)::text FROM cities) AS cities,
          (SELECT count(*)::text FROM theaters) AS theaters,
          (SELECT count(*)::text FROM screens) AS screens,
          (SELECT count(*)::text FROM movies) AS movies
      `);
      return res.rows[0]!;
    };

    const first = await countRows();
    await seedCatalogInfra(testDb.pool);
    await seedFallbackMovies(testDb.pool);
    const second = await countRows();

    expect(second).toEqual(first);
    expect(Number(first.cities)).toBe(5);
    expect(Number(first.movies)).toBe(8);
  });

  it('2. generator for 7 days produces zero overlapping shows and is idempotent on re-run', async () => {
    await seedFullFallback();

    const overlaps = await testDb.pool.query<{ count: string }>(`
      SELECT count(*)::text AS count
      FROM shows a
      JOIN shows b
        ON a.screen_id = b.screen_id
       AND a.id < b.id
       AND a.status = 'SCHEDULED'
       AND b.status = 'SCHEDULED'
       AND tstzrange(a.starts_at, cinebook_cleanup_end(a.ends_at)) && tstzrange(b.starts_at, cinebook_cleanup_end(b.ends_at))
    `);
    expect(overlaps.rows[0]?.count).toBe('0');

    const rerun = await generateShows({ pool: testDb.pool, cache, logger, daysAhead: 7 });
    expect(rerun.created).toBe(0);
  });

  it('3. overlapping show rejected by exclusion constraint (23P01) and admin API returns 409 SHOW_OVERLAP', async () => {
    await seedFullFallback();
    const existing = await testDb.pool.query<{
      id: string;
      movie_id: string;
      screen_id: string;
      starts_at: Date;
      ends_at: Date;
    }>('SELECT id, movie_id, screen_id, starts_at, ends_at FROM shows LIMIT 1');
    const row = existing.rows[0]!;

    // Direct insert 10 minutes after ends_at (inside the 20 min cleanup gap) must hit 23P01.
    const overlappingStart = new Date(row.ends_at.getTime() + 10 * 60 * 1000);
    const overlappingEnd = new Date(overlappingStart.getTime() + 120 * 60 * 1000);

    await expect(
      testDb.pool.query(
        `INSERT INTO shows (id, movie_id, screen_id, starts_at, ends_at, format, language, status)
         VALUES ($1, $2, $3, $4, $5, '2D', 'English', 'SCHEDULED')`,
        [uuidv7(), row.movie_id, row.screen_id, overlappingStart, overlappingEnd],
      ),
    ).rejects.toMatchObject({ code: '23P01' });

    const apiRes = await request(app)
      .post('/admin/shows')
      .set('x-internal-token', INTERNAL_TOKEN)
      .set('x-user-id', uuidv7())
      .set('x-user-role', 'ADMIN')
      .send({
        movieId: row.movie_id,
        screenId: row.screen_id,
        startsAt: overlappingStart.toISOString(),
        format: '2D',
        language: 'English',
      });

    expect(apiRes.status).toBe(409);
    expect(apiRes.body.error.code).toBe('SHOW_OVERLAP');
  });

  it('4. /movies keyset pagination walks every movie exactly once in stable order', async () => {
    await seedFullFallback();

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const url = cursor
        ? `/movies?limit=3&cursor=${encodeURIComponent(cursor)}`
        : '/movies?limit=3';
      const res = await request(app).get(url);
      expect(res.status).toBe(200);
      for (const item of res.body.items as Array<{ id: string }>) {
        seen.push(item.id);
      }
      cursor = res.body.nextCursor as string | null;
    } while (cursor);

    expect(seen).toHaveLength(8);
    expect(new Set(seen).size).toBe(8);
  });

  it('5. /movies/:id/shows?city&date filters strictly by city and Asia/Kolkata day boundaries', async () => {
    await seedFullFallback();
    const movieRes = await testDb.pool.query<{ id: string }>(
      'SELECT id FROM movies ORDER BY popularity DESC LIMIT 1',
    );
    const movieId = movieRes.rows[0]!.id;
    const tomorrow = addDaysToDate(getTodayIstDate(), 1);

    const res = await request(app).get(`/movies/${movieId}/shows?city=bengaluru&date=${tomorrow}`);
    expect(res.status).toBe(200);

    const bengaluruTheaters = await testDb.pool.query<{ name: string }>(
      `SELECT t.name FROM theaters t JOIN cities c ON c.id = t.city_id WHERE c.slug = 'bengaluru'`,
    );
    const allowedNames = new Set(bengaluruTheaters.rows.map((r) => r.name));

    const start = new Date(`${tomorrow}T00:00:00+05:30`).getTime();
    const end = new Date(`${addDaysToDate(tomorrow, 1)}T00:00:00+05:30`).getTime();

    for (const group of res.body as Array<{
      theater: { name: string };
      shows: Array<{ startsAt: string }>;
    }>) {
      expect(allowedNames.has(group.theater.name)).toBe(true);
      for (const slot of group.shows) {
        const ts = new Date(slot.startsAt).getTime();
        expect(ts).toBeGreaterThanOrEqual(start);
        expect(ts).toBeLessThan(end);
      }
    }
  });

  it('6. cache returns MISS then HIT, and invalidates via namespace bump on admin PATCH', async () => {
    await seedFullFallback();
    const movieRes = await testDb.pool.query<{ id: string; title: string; version: number }>(
      'SELECT id, title, version FROM movies LIMIT 1',
    );
    const movie = movieRes.rows[0]!;

    const first = await request(app).get(`/movies/${movie.id}`);
    expect(first.status).toBe(200);
    expect(first.headers['x-cache']).toBe('MISS');

    const second = await request(app).get(`/movies/${movie.id}`);
    expect(second.status).toBe(200);
    expect(second.headers['x-cache']).toBe('HIT');

    const patch = await request(app)
      .patch(`/admin/movies/${movie.id}`)
      .set('x-internal-token', INTERNAL_TOKEN)
      .set('x-user-id', uuidv7())
      .set('x-user-role', 'ADMIN')
      .send({ title: 'Updated Title', version: movie.version });
    expect(patch.status).toBe(200);
    expect(patch.body.version).toBe(movie.version + 1);

    const after = await request(app).get(`/movies/${movie.id}`);
    expect(after.status).toBe(200);
    expect(after.headers['x-cache']).toBe('MISS');
    expect(after.body.title).toBe('Updated Title');
  });

  it('7. ETag returns 304 Not Modified on matching If-None-Match', async () => {
    await seedFullFallback();
    const first = await request(app).get('/cities');
    expect(first.status).toBe(200);
    const etag = first.headers.etag;
    expect(etag).toMatch(/^W\/"/);

    const second = await request(app).get('/cities').set('If-None-Match', etag!);
    expect(second.status).toBe(304);
  });

  it('8. stampede protection: 50 concurrent cold requests execute the DB loader exactly once', async () => {
    let loadCount = 0;
    const loader = async () => {
      loadCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 80));
      return { value: 'fresh' };
    };

    const results = await Promise.all(
      Array.from({ length: 50 }, () =>
        cache.getOrLoad({ ns: 'movies', params: { key: 'stampede-test' }, loader }),
      ),
    );

    expect(loadCount).toBe(1);
    expect(results.every((r) => r.data.value === 'fresh')).toBe(true);
    expect(results.filter((r) => r.cacheStatus === 'MISS')).toHaveLength(1);
    expect(results.filter((r) => r.cacheStatus === 'HIT')).toHaveLength(49);
  });

  it('9. optimistic locking race: two concurrent PATCHes with same version yield one 200 and one 409', async () => {
    await seedFullFallback();
    const movieRes = await testDb.pool.query<{ id: string; version: number }>(
      'SELECT id, version FROM movies LIMIT 1',
    );
    const movie = movieRes.rows[0]!;

    const [a, b] = await Promise.all([
      request(app)
        .patch(`/admin/movies/${movie.id}`)
        .set('x-internal-token', INTERNAL_TOKEN)
        .set('x-user-id', uuidv7())
        .set('x-user-role', 'ADMIN')
        .send({ title: 'Winner A', version: movie.version }),
      request(app)
        .patch(`/admin/movies/${movie.id}`)
        .set('x-internal-token', INTERNAL_TOKEN)
        .set('x-user-id', uuidv7())
        .set('x-user-role', 'ADMIN')
        .send({ title: 'Winner B', version: movie.version }),
    ]);

    const statuses = [a.status, b.status].sort((x, y) => x - y);
    expect(statuses).toEqual([200, 409]);
    const conflictRes = a.status === 409 ? a : b;
    expect(conflictRes.body.error.code).toBe('VERSION_CONFLICT');
  });

  it('11 & 12. TMDB sync retries 429, upserts idempotently, and Redis lock allows only 1 concurrent run', async () => {
    let detailHits = 0;
    let shouldDelayNowPlaying = false;

    const fakeTmdb = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/3/movie/now_playing') {
        if (shouldDelayNowPlaying) {
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            results: url.searchParams.get('page') === '1' ? [{ id: 101 }] : [],
          }),
        );
        return;
      }
      if (url.pathname === '/3/movie/upcoming') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ results: [] }));
        return;
      }
      if (url.pathname === '/3/movie/101') {
        detailHits += 1;
        if (detailHits === 1) {
          res.writeHead(429, { 'retry-after': '1' });
          res.end('Too Many Requests');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 101,
            title: 'Mock TMDB Odyssey',
            overview: 'Synced from fake TMDB',
            runtime: 130,
            release_date: '2026-12-01',
            spoken_languages: [{ english_name: 'English' }],
            genres: [{ name: 'Sci-Fi' }],
            poster_path: '/odyssey.jpg',
            backdrop_path: '/odyssey-bg.jpg',
            vote_average: 8.5,
            popularity: 120.4,
            release_dates: {
              results: [{ iso_3166_1: 'IN', release_dates: [{ certification: 'UA' }] }],
            },
            videos: {
              results: [{ site: 'YouTube', type: 'Trailer', official: true, key: 'yt-101' }],
            },
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) => fakeTmdb.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(fakeTmdb.address() as AddressInfo).port}/3`;

    try {
      // Test 11: 429 Retry-After: 1 retried, upserts cleanly, second run does not duplicate.
      const run1 = await syncTmdbMovies({
        pool: testDb.pool,
        cache,
        logger,
        token: 'fake-token',
        baseUrl,
      });
      expect(run1.skipped).toBe(false);
      expect(run1.upserted).toBe(1);
      expect(detailHits).toBe(2);

      const run2 = await syncTmdbMovies({
        pool: testDb.pool,
        cache,
        logger,
        token: 'fake-token',
        baseUrl,
      });
      expect(run2.skipped).toBe(false);
      const countRes = await testDb.pool.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM movies WHERE tmdb_id = 101',
      );
      expect(countRes.rows[0]?.count).toBe('1');

      // Test 12: two concurrent syncs -> exactly one executes.
      shouldDelayNowPlaying = true;
      const [c1, c2] = await Promise.all([
        syncTmdbMovies({ pool: testDb.pool, cache, logger, token: 'fake-token', baseUrl }),
        syncTmdbMovies({ pool: testDb.pool, cache, logger, token: 'fake-token', baseUrl }),
      ]);
      expect([c1.skipped, c2.skipped].sort()).toEqual([false, true]);
    } finally {
      await new Promise<void>((resolve) => fakeTmdb.close(() => resolve()));
    }
  });

  it('13. fallback mode loads 8 fallback movies and generates shows', async () => {
    const { movies, gen } = await seedFullFallback();
    expect(movies).toBe(8);
    expect(gen.created).toBeGreaterThan(0);

    const res = await request(app).get('/movies');
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(8);
    expect(res.body.items.every((m: { source: string }) => m.source === 'FALLBACK')).toBe(true);
  });

  it('15. Part 0.1: survives TMDB timeout with fallback movies, then archives fallbacks after >=8 TMDB movies sync', async () => {
    await seedCatalogInfra(testDb.pool);
    let failMode = true;

    const fakeTmdb = http.createServer((req, res) => {
      if (failMode) {
        req.socket.destroy();
        return;
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/3/movie/now_playing') {
        const ids =
          url.searchParams.get('page') === '1'
            ? Array.from({ length: 8 }, (_, i) => ({ id: 500 + i }))
            : [];
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ results: ids }));
        return;
      }
      if (url.pathname === '/3/movie/upcoming') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ results: [] }));
        return;
      }
      const match = url.pathname.match(/^\/3\/movie\/(\d+)$/);
      if (match) {
        const id = Number(match[1]);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id,
            title: `Recovered TMDB Film ${id}`,
            overview: 'Synced after TMDB recovered',
            runtime: 120,
            release_date: '2026-12-01',
            spoken_languages: [{ english_name: 'English' }],
            genres: [{ name: 'Drama' }],
            poster_path: `/film-${id}.jpg`,
            backdrop_path: `/film-${id}-bg.jpg`,
            vote_average: 7.9,
            popularity: 100 - (id - 500),
            release_dates: {
              results: [{ iso_3166_1: 'IN', release_dates: [{ certification: 'UA' }] }],
            },
            videos: { results: [] },
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) => fakeTmdb.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(fakeTmdb.address() as AddressInfo).port}/3`;

    try {
      // 1. Failing TMDB -> fallback movies seeded so site is never empty, readiness still 200.
      await expect(
        syncTmdbMovies({
          pool: testDb.pool,
          cache,
          logger,
          token: 'fake-token',
          baseUrl,
        }),
      ).rejects.toThrow();

      await seedFallbackMovies(testDb.pool);
      const fallbackNow = await testDb.pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM movies WHERE source = 'FALLBACK' AND status = 'NOW_SHOWING'`,
      );
      expect(Number(fallbackNow.rows[0]?.count)).toBeGreaterThan(0);

      const readyRes = await request(app).get('/health/ready');
      expect(readyRes.status).toBe(200);

      // 2. TMDB recovers with 8 NOW_SHOWING movies -> upserts TMDB movies and archives fallbacks.
      failMode = false;
      const recovered = await syncTmdbMovies({
        pool: testDb.pool,
        cache,
        logger,
        token: 'fake-token',
        baseUrl,
      });
      expect(recovered.skipped).toBe(false);
      expect(recovered.upserted).toBe(8);
      expect(recovered.archived).toBe(8);

      const counts = await testDb.pool.query<{ tmdb_active: string; fallback_active: string }>(
        `SELECT
           (SELECT count(*)::text FROM movies WHERE source = 'TMDB' AND status = 'NOW_SHOWING') AS tmdb_active,
           (SELECT count(*)::text FROM movies WHERE source = 'FALLBACK' AND status <> 'ARCHIVED') AS fallback_active`,
      );
      expect(counts.rows[0]?.tmdb_active).toBe('8');
      expect(counts.rows[0]?.fallback_active).toBe('0');
    } finally {
      await new Promise<void>((resolve) => fakeTmdb.close(() => resolve()));
    }
  });

  it('16. Phase 10: serves admin list endpoints and guards DELETE /admin/shows/:id with SHOW_HAS_BOOKINGS', async () => {
    const { gen } = await seedFullFallback();
    expect(gen.created).toBeGreaterThan(0);

    const adminHeaders = {
      'x-internal-token': INTERNAL_TOKEN,
      'x-user-id': '01960d8a-7f5b-7000-8000-000000000099',
      'x-user-role': 'ADMIN',
    };

    const theatersRes = await request(app).get('/admin/theaters').set(adminHeaders);
    expect(theatersRes.status).toBe(200);
    expect(theatersRes.body.items.length).toBeGreaterThan(0);
    expect(theatersRes.body.items[0].screens.length).toBeGreaterThan(0);

    const moviesRes = await request(app).get('/admin/movies').set(adminHeaders);
    expect(moviesRes.status).toBe(200);
    expect(moviesRes.body.items.length).toBeGreaterThan(0);

    const showsRes = await request(app).get('/admin/shows?limit=10').set(adminHeaders);
    expect(showsRes.status).toBe(200);
    expect(showsRes.body.items.length).toBeGreaterThan(0);
    const targetShow = showsRes.body.items[0] as { id: string; version: number };

    // Spin up a fake booking-service returning confirmed=1 for active-count check.
    const fakeBooking = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ confirmed: 1, pending: 0 }));
    });
    await new Promise<void>((resolve) => fakeBooking.listen(0, '127.0.0.1', resolve));
    const fakePort = (fakeBooking.address() as AddressInfo).port;
    const prevBookingUrl = process.env.BOOKING_URL;
    process.env.BOOKING_URL = `http://127.0.0.1:${fakePort}`;

    try {
      const localRepo = createCatalogRepository(testDb.pool, 'https://image.tmdb.org/t/p');
      const guardedApp = createCatalogApp({
        logger,
        pool: testDb.pool,
        redis,
        catalogService: createCatalogService({ repo: localRepo, cache }),
        internalToken: INTERNAL_TOKEN,
      });

      const cancelRes = await request(guardedApp)
        .delete(`/admin/shows/${targetShow.id}`)
        .set(adminHeaders)
        .send({ version: targetShow.version });

      expect(cancelRes.status).toBe(409);
      expect(cancelRes.body.error.code).toBe('SHOW_HAS_BOOKINGS');
    } finally {
      if (prevBookingUrl === undefined) {
        delete process.env.BOOKING_URL;
      } else {
        process.env.BOOKING_URL = prevBookingUrl;
      }
      await new Promise<void>((resolve) => fakeBooking.close(() => resolve()));
    }
  });

  it('10. serves /movies from Postgres when Redis is stopped (fail open)', async () => {
    await seedFullFallback();
    redisStopped = true;
    await redisContainer.stop();
    await new Promise((resolve) => setTimeout(resolve, 200));

    const res = await request(app).get('/movies');
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(8);
    expect(res.headers['x-cache']).toBe('MISS');
  });

  it('14. Part 0: rolls back entire (screen, day) on mid-day failure and completes cleanly on rerun', async () => {
    await seedCatalogInfra(testDb.pool);
    await seedFallbackMovies(testDb.pool);

    const screenRes = await testDb.pool.query<{ id: string }>('SELECT id FROM screens LIMIT 1');
    const targetScreenId = screenRes.rows[0]!.id;
    const startDate = getTodayIstDate();

    await expect(
      generateShows({
        pool: testDb.pool,
        logger,
        daysAhead: 1,
        startDate,
        beforeSlotInsert({ screenId, slotIndex }) {
          if (screenId === targetScreenId && slotIndex === 3) {
            throw new Error('simulated crash on 3rd insert');
          }
        },
      }),
    ).rejects.toThrow('simulated crash on 3rd insert');

    const afterFail = await testDb.pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM shows WHERE screen_id = $1',
      [targetScreenId],
    );
    expect(afterFail.rows[0]?.count).toBe('0');

    const rerun = await generateShows({
      pool: testDb.pool,
      logger,
      daysAhead: 1,
      startDate,
    });
    expect(rerun.created).toBeGreaterThan(0);

    const afterRerun = await testDb.pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM shows WHERE screen_id = $1',
      [targetScreenId],
    );
    expect(Number(afterRerun.rows[0]?.count)).toBeGreaterThanOrEqual(4);
  });
});
