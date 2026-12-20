import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import type { InternalShowDetail } from '@cinebook/contracts/catalog';
import { createPool, type Pool } from '@cinebook/db';
import { createLogger } from '@cinebook/logger';
import { createRedis, type RedisClient } from '@cinebook/redis';
import { startPostgres, startRedis, type StartedContainer } from '@cinebook/testing';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createBookingApp } from '../src/app.js';
import { createCatalogClient } from '../src/catalog/client.js';
import { runBookingMigrations } from '../src/db/migrate.js';
import { createSeatLockManager, seatLockKey } from '../src/locks/seat-locks.js';
import { createBookingMetrics, type BookingMetrics } from '../src/metrics/index.js';
import { createBookingService, type BookingServiceHooks } from '../src/services/booking.service.js';
import { createBookingTransitions, type BookingTransitions } from '../src/services/transitions.js';

const INTERNAL_TOKEN = 'booking-test-internal-token-123456';

function makeShow(
  id: string,
  overrides: {
    startsAt?: string;
    status?: 'SCHEDULED' | 'CANCELLED';
    rows?: string[];
    seatsPerRow?: number;
    blocked?: string[];
    capacity?: number;
  } = {},
): InternalShowDetail {
  const rows = overrides.rows ?? ['A', 'B', 'C', 'D', 'E', 'F'];
  const seatsPerRow = overrides.seatsPerRow ?? 20;
  const blocked = overrides.blocked ?? ['A1'];
  const capacity = overrides.capacity ?? rows.length * seatsPerRow - blocked.length;
  const startsAt = overrides.startsAt ?? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  return {
    id,
    startsAt,
    endsAt: new Date(new Date(startsAt).getTime() + 150 * 60 * 1000).toISOString(),
    format: '2D',
    language: 'Hindi',
    version: 1,
    status: overrides.status ?? 'SCHEDULED',
    layoutVersion: 1,
    movie: {
      id: '01960d8a-7f5b-7000-8000-000000000100',
      title: 'Monsoon Protocol',
      runtimeMin: 140,
      certification: 'UA',
      posterUrl: null,
    },
    theater: {
      id: '01960d8a-7f5b-7000-8000-000000000200',
      name: 'Orion Luxe Cinemas',
      address: 'Rajajinagar',
      citySlug: 'bengaluru',
      cityName: 'Bengaluru',
    },
    screen: {
      id: '01960d8a-7f5b-7000-8000-000000000300',
      name: 'Audi 1',
      capacity,
      layout: {
        rows,
        seatsPerRow,
        aisleAfter: [10],
        tiers: [
          { name: 'CLASSIC', rows: rows.slice(0, Math.min(2, rows.length)), price: 20000 },
          ...(rows.length > 2
            ? [{ name: 'PRIME', rows: rows.slice(2, Math.min(5, rows.length)), price: 32000 }]
            : []),
          ...(rows.length > 5 ? [{ name: 'RECLINER', rows: rows.slice(5), price: 55000 }] : []),
        ],
        blocked,
      },
    },
    tiers: [
      { name: 'CLASSIC', rows: rows.slice(0, Math.min(2, rows.length)), pricePaise: 20000 },
      ...(rows.length > 2
        ? [{ name: 'PRIME', rows: rows.slice(2, Math.min(5, rows.length)), pricePaise: 32000 }]
        : []),
      ...(rows.length > 5 ? [{ name: 'RECLINER', rows: rows.slice(5), pricePaise: 55000 }] : []),
    ],
  };
}

interface InstanceHandle {
  id: string;
  url: string;
  server: http.Server;
  pool: Pool;
  redis: RedisClient;
  transitions: BookingTransitions;
  metrics: BookingMetrics;
}

describe('@cinebook/booking-service integration (3 replicas)', () => {
  let pgContainer: StartedContainer;
  let redisContainer: StartedContainer;
  let catalogServer: http.Server;
  let catalogUrl: string;
  let sharedPool: Pool;
  let sharedRedis: RedisClient;
  let instances: InstanceHandle[] = [];
  let rr = 0;
  let redisStopped = false;
  let metricCounts: Record<string, number> = {};
  const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 200 });

  const shows = new Map<string, InternalShowDetail>();
  const hooks: BookingServiceHooks = {};

  const defaultShowId = '01960d8a-7f5b-7000-8000-000000001001';
  const shortHoldShowId = '01960d8a-7f5b-7000-8000-000000001002';
  const closingShowId = '01960d8a-7f5b-7000-8000-000000001003';
  const cancelledShowId = '01960d8a-7f5b-7000-8000-000000001004';
  const cancelClosedShowId = '01960d8a-7f5b-7000-8000-000000001005';
  const availShowId = '01960d8a-7f5b-7000-8000-000000001006';

  const pickUrl = () => {
    const inst = instances[rr % instances.length]!;
    rr += 1;
    return inst.url;
  };

  async function apiReq(
    url: string,
    method: string,
    path: string,
    opts: {
      userId?: string;
      role?: 'USER' | 'ADMIN';
      idempotencyKey?: string;
      internal?: boolean;
      body?: unknown;
    } = {},
  ) {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (opts.userId) {
      headers['x-internal-token'] = INTERNAL_TOKEN;
      headers['x-user-id'] = opts.userId;
      headers['x-user-role'] = opts.role ?? 'USER';
    } else if (opts.internal) {
      headers['x-internal-token'] = INTERNAL_TOKEN;
    }
    if (opts.idempotencyKey !== undefined) {
      headers['idempotency-key'] = opts.idempotencyKey;
    }
    let bodyStr: string | undefined;
    if (opts.body !== undefined) {
      headers['content-type'] = 'application/json';
      bodyStr = JSON.stringify(opts.body);
      headers['content-length'] = String(Buffer.byteLength(bodyStr));
    }

    const parsed = new URL(`${url}${path}`);
    return new Promise<{
      status: number;
      headers: { get: (name: string) => string | null };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- flexible JSON test response helper
      body: Record<string, any>;
    }>((resolve, reject) => {
      const req = http.request(
        {
          hostname: parsed.hostname,
          port: parsed.port,
          path: parsed.pathname + parsed.search,
          method,
          headers,
          agent: httpAgent,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let json: unknown = undefined;
            if (text) {
              try {
                json = JSON.parse(text);
              } catch {
                json = text;
              }
            }
            resolve({
              status: res.statusCode ?? 0,
              headers: {
                get: (name: string) => {
                  const val = res.headers[name.toLowerCase()];
                  if (val === undefined) return null;
                  return Array.isArray(val) ? val.join(', ') : val;
                },
              },
              // eslint-disable-next-line @typescript-eslint/no-explicit-any -- flexible JSON test response helper
              body: json as Record<string, any>,
            });
          });
        },
      );
      req.on('error', reject);
      if (bodyStr !== undefined) req.write(bodyStr);
      req.end();
    });
  }

  function makeMetrics(redis: RedisClient): BookingMetrics {
    const base = createBookingMetrics(redis);
    return {
      inc(name) {
        metricCounts[name] = (metricCounts[name] ?? 0) + 1;
        base.inc(name);
      },
      incConflictBucket(nowMs) {
        base.incConflictBucket(nowMs);
      },
      read: (name) => base.read(name),
    };
  }

  async function startInstance(id: string, holdTtlSec = 300): Promise<InstanceHandle> {
    const logger = createLogger({
      service: id,
      level: 'silent',
      destination: new Writable({
        write(_c, _e, cb) {
          cb();
        },
      }),
    });
    const pool = createPool({ connectionString: pgContainer.url, max: 15, applicationName: id });
    const redis = createRedis(redisContainer.url, {
      name: id,
      logger,
      enableOfflineQueue: false,
      commandTimeout: 200,
      maxRetriesPerRequest: 1,
    });
    const seatLocks = createSeatLockManager({ redis, logger, timeoutMs: 200 });
    const metrics = makeMetrics(redis);
    const catalogClient = createCatalogClient({
      catalogUrl,
      internalToken: INTERNAL_TOKEN,
      redis,
      logger,
      redisTimeoutMs: 200,
    });
    const bookingService = createBookingService({
      pool,
      redis,
      catalogClient,
      seatLocks,
      metrics,
      holdTtlSec,
      maxSeatsPerBooking: 6,
      bookingCutoffMin: 10,
      hooks,
    });
    const transitions = createBookingTransitions({
      pool,
      seatLocks,
      cancelWindowMin: 120,
    });
    const app = createBookingApp({
      logger,
      pool,
      redis,
      instanceId: id,
      internalToken: INTERNAL_TOKEN,
      bookingService,
      transitions,
      metrics,
    });
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', 2048);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    return { id, url: `http://127.0.0.1:${port}`, server, pool, redis, transitions, metrics };
  }

  beforeAll(async () => {
    [pgContainer, redisContainer] = await Promise.all([startPostgres(), startRedis()]);
    await Promise.all([
      runBookingMigrations(pgContainer.url),
      // Verify advisory-locked concurrent migrations are safe when 3 replicas boot together.
      runBookingMigrations(pgContainer.url),
      runBookingMigrations(pgContainer.url),
    ]);

    shows.set(defaultShowId, makeShow(defaultShowId));
    shows.set(shortHoldShowId, makeShow(shortHoldShowId));
    shows.set(
      closingShowId,
      makeShow(closingShowId, { startsAt: new Date(Date.now() + 5 * 60 * 1000).toISOString() }),
    );
    shows.set(cancelledShowId, makeShow(cancelledShowId, { status: 'CANCELLED' }));
    shows.set(
      cancelClosedShowId,
      makeShow(cancelClosedShowId, {
        startsAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      }),
    );
    shows.set(
      availShowId,
      makeShow(availShowId, {
        rows: ['A', 'B', 'C', 'D', 'E'],
        seatsPerRow: 20,
        blocked: [],
        capacity: 100,
      }),
    );

    catalogServer = http.createServer((req, res) => {
      const m = /^\/internal\/shows\/([^/?]+)/.exec(req.url ?? '');
      if (m) {
        const show = shows.get(decodeURIComponent(m[1]!));
        if (!show) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Show not found' } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(show));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => catalogServer.listen(0, '127.0.0.1', resolve));
    catalogUrl = `http://127.0.0.1:${(catalogServer.address() as AddressInfo).port}`;

    sharedPool = createPool({ connectionString: pgContainer.url, max: 10 });
    sharedRedis = createRedis(redisContainer.url, {
      name: 'booking-test-shared',
      enableOfflineQueue: false,
      commandTimeout: 250,
      maxRetriesPerRequest: 1,
    });

    instances = await Promise.all([
      startInstance('booking-1'),
      startInstance('booking-2'),
      startInstance('booking-3'),
    ]);
  });

  beforeEach(async () => {
    hooks.beforeHoldCommit = undefined;
    metricCounts = {};
    await sharedPool.query(
      'TRUNCATE TABLE booking_seats, bookings, idempotency_keys, outbox, processed_events CASCADE',
    );
    if (!redisStopped) {
      await sharedRedis.flushall();
    }
  });

  afterAll(async () => {
    httpAgent.destroy();
    for (const inst of instances) {
      await new Promise<void>((resolve) => inst.server.close(() => resolve()));
      await inst.pool.end();
      if (redisStopped) inst.redis.disconnect();
      else await inst.redis.quit();
    }
    await new Promise<void>((resolve) => catalogServer?.close(() => resolve()));
    await sharedPool?.end();
    if (redisStopped) sharedRedis?.disconnect();
    else await sharedRedis?.quit();
    await pgContainer?.stop();
    if (!redisStopped) await redisContainer?.stop();
  });

  it('1. hold happy path: 201, price snapshot, total correct, outbox booking.held exists', async () => {
    const userId = uuidv7();
    const res = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId,
      idempotencyKey: uuidv7(),
      body: { showId: defaultShowId, seats: ['F7', 'A2'] },
    });

    expect(res.status).toBe(201);
    expect(res.headers.get('x-served-by')).toMatch(/^booking-[123]$/);
    expect(res.body.booking.status).toBe('PENDING');
    expect(res.body.booking.totalPaise).toBe(20000 + 55000);
    expect(res.body.booking.seats).toEqual([
      { code: 'A2', tier: 'CLASSIC', pricePaise: 20000 },
      { code: 'F7', tier: 'RECLINER', pricePaise: 55000 },
    ]);

    const outbox = await sharedPool.query<{ type: string; aggregate_id: string }>(
      'SELECT type, aggregate_id FROM outbox WHERE aggregate_id = $1',
      [res.body.booking.id],
    );
    expect(outbox.rows).toEqual([{ type: 'booking.held', aggregate_id: res.body.booking.id }]);
  });

  it('2. 1,000 concurrent holds on one seat across 3 instances (with Redis): exactly 1 x 201, 999 x 409', async () => {
    const latencies: number[] = [];
    const t0 = performance.now();
    const results = await Promise.all(
      Array.from({ length: 1000 }, async () => {
        const rs = performance.now();
        const r = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
          userId: uuidv7(),
          idempotencyKey: uuidv7(),
          body: { showId: defaultShowId, seats: ['E7'] },
        });
        latencies.push(performance.now() - rs);
        return r;
      }),
    );
    const durationMs = Math.round(performance.now() - t0);
    latencies.sort((a, b) => a - b);
    const pct = (p: number) =>
      Math.round(
        latencies[Math.min(latencies.length - 1, Math.ceil((p / 100) * latencies.length) - 1)]! *
          10,
      ) / 10;

    const wins = results.filter((r) => r.status === 201);
    const conflicts = results.filter(
      (r) => r.status === 409 && r.body?.error?.code === 'SEAT_TAKEN',
    );
    const others = results.filter((r) => r.status !== 201 && r.status !== 409);

    console.log(
      `[Test 2] 1,000 holds (Redis UP): wins=${wins.length}, 409=${conflicts.length}, other=${others.length}, duration=${durationMs}ms, p50=${pct(50)}ms, p95=${pct(95)}ms, p99=${pct(99)}ms, redis_conflicts=${metricCounts.redis_conflicts ?? 0}, db_conflicts=${metricCounts.db_conflicts ?? 0}`,
    );

    expect(wins).toHaveLength(1);
    expect(conflicts).toHaveLength(999);
    expect(others).toHaveLength(0);

    const active = await sharedPool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM booking_seats WHERE show_id = $1 AND seat_code = $2 AND active',
      [defaultShowId, 'E7'],
    );
    expect(Number(active.rows[0]!.count)).toBe(1);
  });

  it('4. deadlock test: 50 concurrent opposite-order pairs ([A1..A2] vs [A2..A1]) -> no 500s, 1 winner per pair', async () => {
    const t0 = performance.now();
    const pairs = Array.from({ length: 50 }, (_, idx) => {
      const row = String.fromCharCode(65 + (idx % 6));
      const seat1 = `${row}${((idx * 2) % 18) + 2}`;
      const seat2 = `${row}${((idx * 2) % 18) + 3}`;
      return [
        { showId: defaultShowId, seats: [seat1, seat2] },
        { showId: defaultShowId, seats: [seat2, seat1] },
      ];
    });

    // Use distinct shows per pair so pairs don't interfere with each other.
    const pairResults = await Promise.all(
      pairs.map(async ([a, b], i) => {
        const sId = uuidv7();
        shows.set(sId, makeShow(sId));
        const [ra, rb] = await Promise.all([
          apiReq(pickUrl(), 'POST', '/bookings/hold', {
            userId: uuidv7(),
            idempotencyKey: uuidv7(),
            body: { showId: sId, seats: a!.seats },
          }),
          apiReq(pickUrl(), 'POST', '/bookings/hold', {
            userId: uuidv7(),
            idempotencyKey: uuidv7(),
            body: { showId: sId, seats: b!.seats },
          }),
        ]);
        return { i, ra, rb };
      }),
    );
    const durationMs = Math.round(performance.now() - t0);

    let fiveHundreds = 0;
    for (const p of pairResults) {
      if (p.ra.status >= 500) fiveHundreds += 1;
      if (p.rb.status >= 500) fiveHundreds += 1;
      const statuses = [p.ra.status, p.rb.status].sort();
      expect(statuses).toEqual([201, 409]);
    }
    console.log(`[Test 4] 50 opposite-order pairs: 500s=${fiveHundreds}, duration=${durationMs}ms`);
    expect(fiveHundreds).toBe(0);
  });

  it('5. overlapping sets fuzz: 300 concurrent random 2-4 seat holds in one 20-seat row -> disjoint winners', async () => {
    const t0 = performance.now();
    const fuzzShowId = uuidv7();
    shows.set(fuzzShowId, makeShow(fuzzShowId, { rows: ['E'], seatsPerRow: 20, blocked: [] }));

    const results = await Promise.all(
      Array.from({ length: 300 }, () => {
        const size = 2 + Math.floor(Math.random() * 3); // 2..4 seats
        const start = 1 + Math.floor(Math.random() * (21 - size));
        const seats = Array.from({ length: size }, (_, k) => `E${start + k}`);
        return apiReq(pickUrl(), 'POST', '/bookings/hold', {
          userId: uuidv7(),
          idempotencyKey: uuidv7(),
          body: { showId: fuzzShowId, seats },
        });
      }),
    );
    const durationMs = Math.round(performance.now() - t0);

    const winners = results.filter((r) => r.status === 201);
    const others = results.filter((r) => r.status !== 201 && r.status !== 409);
    expect(others).toHaveLength(0);

    const dupes = await sharedPool.query<{ seat_code: string; cnt: string }>(
      `SELECT seat_code, COUNT(*)::text AS cnt
       FROM booking_seats
       WHERE show_id = $1 AND active
       GROUP BY seat_code
       HAVING COUNT(*) > 1`,
      [fuzzShowId],
    );
    expect(dupes.rows).toHaveLength(0);

    const seenSeats = new Set<string>();
    for (const w of winners) {
      for (const s of w.body.booking.seats as Array<{ code: string }>) {
        expect(seenSeats.has(s.code)).toBe(false);
        seenSeats.add(s.code);
      }
    }
    console.log(
      `[Test 5] 300 overlapping fuzz holds: winners=${winners.length}, seatsClaimed=${seenSeats.size}, duration=${durationMs}ms`,
    );
  });

  it('6. idempotency: 10 sequential replays, 10 concurrent retries, and 422 on payload mismatch', async () => {
    const userId = uuidv7();
    const key = uuidv7();
    const body = { showId: defaultShowId, seats: ['B4', 'B5'] };

    // Sequential 10x
    const first = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId,
      idempotencyKey: key,
      body,
    });
    expect(first.status).toBe(201);
    for (let i = 0; i < 9; i++) {
      const replay = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
        userId,
        idempotencyKey: key,
        body,
      });
      expect(replay.status).toBe(201);
      expect(replay.headers.get('idempotent-replayed')).toBe('true');
      expect(replay.body).toEqual(first.body);
    }

    // Payload mismatch -> 422
    const mismatch = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId,
      idempotencyKey: key,
      body: { showId: defaultShowId, seats: ['B6'] },
    });
    expect(mismatch.status).toBe(422);
    expect(mismatch.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    // Concurrent 10x with fresh key + fresh user
    const user2 = uuidv7();
    const key2 = uuidv7();
    const conc = await Promise.all(
      Array.from({ length: 10 }, () =>
        apiReq(pickUrl(), 'POST', '/bookings/hold', {
          userId: user2,
          idempotencyKey: key2,
          body: { showId: defaultShowId, seats: ['C4', 'C5'] },
        }),
      ),
    );
    const replays = conc.filter((r) => r.headers.get('idempotent-replayed') === 'true');
    const inProgress = conc.filter(
      (r) => r.status === 409 && r.body?.error?.code === 'REQUEST_IN_PROGRESS',
    );
    const created = conc.filter(
      (r) => r.status === 201 && r.headers.get('idempotent-replayed') !== 'true',
    );
    expect(created).toHaveLength(1);
    expect(created.length + replays.length + inProgress.length).toBe(10);
    console.log(
      `[Test 6] idempotency: seqReplays=9, concCreated=${created.length}, concReplays=${replays.length}, concInProgress=${inProgress.length}, mismatchStatus=${mismatch.status}`,
    );

    const dbCount = await sharedPool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM bookings WHERE user_id = $1',
      [user2],
    );
    expect(Number(dbCount.rows[0]!.count)).toBe(1);
  });

  it('7. crash takeover: stale IN_PROGRESS row (locked_at 60s ago) is taken over and completes', async () => {
    const userId = uuidv7();
    const key = uuidv7();
    const body = { showId: defaultShowId, seats: ['D3'] };
    const { computeRequestHash } = await import('../src/middleware/idempotency.js');
    const hash = computeRequestHash('POST', '/bookings/hold', body);

    await sharedPool.query(
      `INSERT INTO idempotency_keys (user_id, key, request_hash, status, locked_at)
       VALUES ($1, $2, $3, 'IN_PROGRESS', now() - interval '60 seconds')`,
      [userId, key, hash],
    );

    const res = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId,
      idempotencyKey: key,
      body,
    });
    expect(res.status).toBe(201);
  });

  it('8. 5xx is retryable: deletes idempotency key on 500 so retry with same key succeeds', async () => {
    const userId = uuidv7();
    const key = uuidv7();
    let failOnce = true;
    hooks.beforeHoldCommit = () => {
      if (failOnce) {
        failOnce = false;
        throw new Error('Injected DB failure');
      }
    };

    const first = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId,
      idempotencyKey: key,
      body: { showId: defaultShowId, seats: ['D5'] },
    });
    expect(first.status).toBe(500);

    const retry = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId,
      idempotencyKey: key,
      body: { showId: defaultShowId, seats: ['D5'] },
    });
    expect(retry.status).toBe(201);
  });

  it('9. lazy expiry: expired PENDING hold is expired on next hold and outbox booking.expired written', async () => {
    const shortInst = await startInstance('booking-short', 2);
    try {
      const userA = uuidv7();
      const userB = uuidv7();
      const holdA = await apiReq(shortInst.url, 'POST', '/bookings/hold', {
        userId: userA,
        idempotencyKey: uuidv7(),
        body: { showId: shortHoldShowId, seats: ['F7'] },
      });
      expect(holdA.status).toBe(201);

      await new Promise((r) => setTimeout(r, 2500));

      const holdB = await apiReq(shortInst.url, 'POST', '/bookings/hold', {
        userId: userB,
        idempotencyKey: uuidv7(),
        body: { showId: shortHoldShowId, seats: ['F7'] },
      });
      expect(holdB.status).toBe(201);

      const bookingA = await sharedPool.query<{ status: string; close_reason: string }>(
        'SELECT status, close_reason FROM bookings WHERE id = $1',
        [holdA.body.booking.id],
      );
      expect(bookingA.rows[0]).toEqual({ status: 'EXPIRED', close_reason: 'HOLD_EXPIRED' });

      const outboxExp = await sharedPool.query<{ type: string }>(
        `SELECT type FROM outbox WHERE aggregate_id = $1 AND type = 'booking.expired'`,
        [holdA.body.booking.id],
      );
      expect(outboxExp.rows).toHaveLength(1);
    } finally {
      await new Promise<void>((resolve) => shortInst.server.close(() => resolve()));
      await shortInst.pool.end();
      await shortInst.redis.quit();
    }
  });

  it('10. release: owner gets 204, seat free on map and Redis key deleted; other user gets 404', async () => {
    const owner = uuidv7();
    const stranger = uuidv7();
    const held = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId: owner,
      idempotencyKey: uuidv7(),
      body: { showId: defaultShowId, seats: ['F8'] },
    });
    expect(held.status).toBe(201);
    expect(await sharedRedis.exists(seatLockKey(defaultShowId, 'F8'))).toBe(1);

    const deny = await apiReq(pickUrl(), 'DELETE', `/bookings/${held.body.booking.id}/hold`, {
      userId: stranger,
    });
    expect(deny.status).toBe(404);

    const ok = await apiReq(pickUrl(), 'DELETE', `/bookings/${held.body.booking.id}/hold`, {
      userId: owner,
    });
    expect(ok.status).toBe(204);
    expect(await sharedRedis.exists(seatLockKey(defaultShowId, 'F8'))).toBe(0);

    const map = await apiReq(pickUrl(), 'GET', `/shows/${defaultShowId}/seats`, { userId: owner });
    expect(map.body.mine).toEqual([]);
    expect(map.body.held).toEqual([]);
  });

  it('11. one pending hold per user per show -> 409 ACTIVE_HOLD_EXISTS with existing bookingId', async () => {
    const userId = uuidv7();
    const first = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId,
      idempotencyKey: uuidv7(),
      body: { showId: defaultShowId, seats: ['B8'] },
    });
    expect(first.status).toBe(201);

    const second = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId,
      idempotencyKey: uuidv7(),
      body: { showId: defaultShowId, seats: ['B9'] },
    });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('ACTIVE_HOLD_EXISTS');
    expect(second.body.error.details.bookingId).toBe(first.body.booking.id);
  });

  it('12. validation: unknown seat, blocked seat, 7 seats, closing show, cancelled show, missing Idempotency-Key', async () => {
    const userId = uuidv7();
    const unknown = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId,
      idempotencyKey: uuidv7(),
      body: { showId: defaultShowId, seats: ['Z9'] },
    });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe('INVALID_SEAT');

    const blocked = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId,
      idempotencyKey: uuidv7(),
      body: { showId: defaultShowId, seats: ['A1'] },
    });
    expect(blocked.status).toBe(400);
    expect(blocked.body.error.code).toBe('INVALID_SEAT');

    const tooMany = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId,
      idempotencyKey: uuidv7(),
      body: { showId: defaultShowId, seats: ['B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8'] },
    });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.error.code).toBe('INVALID_SEAT');

    const closing = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId,
      idempotencyKey: uuidv7(),
      body: { showId: closingShowId, seats: ['B2'] },
    });
    expect(closing.status).toBe(409);
    expect(closing.body.error.code).toBe('BOOKING_CLOSED');

    const cancelled = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId,
      idempotencyKey: uuidv7(),
      body: { showId: cancelledShowId, seats: ['B2'] },
    });
    expect(cancelled.status).toBe(409);
    expect(cancelled.body.error.code).toBe('BOOKING_CLOSED');

    const missingKey = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId,
      body: { showId: defaultShowId, seats: ['B2'] },
    });
    expect(missingKey.status).toBe(400);
    expect(missingKey.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('13. confirm vs expire race: 100 iterations end in exactly 1 terminal state & 1 matching outbox event', async () => {
    const t0 = performance.now();
    let confirmedCount = 0;
    let expiredCount = 0;

    for (let i = 0; i < 100; i++) {
      const bookingId = uuidv7();
      const userId = uuidv7();
      const seatCode = `A${(i % 18) + 2}`;
      const showId = uuidv7();
      shows.set(showId, makeShow(showId));

      await sharedPool.query(
        `INSERT INTO bookings (id, user_id, show_id, show_starts_at, status, total_paise, expires_at)
         VALUES ($1, $2, $3, now() + interval '1 day', 'PENDING', 20000, now() + interval '25 milliseconds')`,
        [bookingId, userId, showId],
      );
      await sharedPool.query(
        `INSERT INTO booking_seats (id, booking_id, show_id, seat_code, tier, price_paise, active)
         VALUES ($1, $2, $3, $4, 'CLASSIC', 20000, true)`,
        [uuidv7(), bookingId, showId, seatCode],
      );

      await new Promise((r) => setTimeout(r, 15));
      const [cRes, eRes] = await Promise.all([
        instances[0]!.transitions.confirm(bookingId, uuidv7()),
        instances[1]!.transitions.expire(bookingId),
      ]);

      const bRow = await sharedPool.query<{ status: string }>(
        'SELECT status FROM bookings WHERE id = $1',
        [bookingId],
      );
      const seatRow = await sharedPool.query<{ active: boolean }>(
        'SELECT active FROM booking_seats WHERE booking_id = $1',
        [bookingId],
      );
      const outboxRows = await sharedPool.query<{ type: string }>(
        `SELECT type FROM outbox WHERE aggregate_id = $1 AND type IN ('booking.confirmed', 'booking.expired')`,
        [bookingId],
      );

      const status = bRow.rows[0]!.status;
      if (status === 'CONFIRMED') {
        confirmedCount += 1;
        expect(seatRow.rows[0]!.active).toBe(true);
        expect(outboxRows.rows.map((r) => r.type)).toEqual(['booking.confirmed']);
      } else if (status === 'EXPIRED') {
        expiredCount += 1;
        expect(seatRow.rows[0]!.active).toBe(false);
        expect(outboxRows.rows.map((r) => r.type)).toEqual(['booking.expired']);
      } else {
        // Rare case where both ran before expires_at <= now() — still consistent pending state.
        expect(status).toBe('PENDING');
        expect(cRes.outcome === 'CONFIRMED' || eRes.outcome === 'EXPIRED').toBe(false);
      }
    }

    const durationMs = Math.round(performance.now() - t0);
    console.log(
      `[Test 13] confirm vs expire (100 iters): confirmed=${confirmedCount}, expired=${expiredCount}, duration=${durationMs}ms`,
    );
    expect(confirmedCount + expiredCount).toBeGreaterThan(0);
  });

  it('14. confirm idempotency: CONFIRMED then ALREADY_CONFIRMED; after expiry -> LATE', async () => {
    const userId = uuidv7();
    const paymentId = uuidv7();
    const held = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId,
      idempotencyKey: uuidv7(),
      body: { showId: defaultShowId, seats: ['C2'] },
    });
    const id = held.body.booking.id as string;

    const c1 = await apiReq(pickUrl(), 'POST', `/internal/bookings/${id}/confirm`, {
      internal: true,
      body: { paymentId },
    });
    expect(c1.body).toEqual({ outcome: 'CONFIRMED' });

    const c2 = await apiReq(pickUrl(), 'POST', `/internal/bookings/${id}/confirm`, {
      internal: true,
      body: { paymentId },
    });
    expect(c2.body).toEqual({ outcome: 'ALREADY_CONFIRMED' });

    // Expired booking -> LATE
    const expBookingId = uuidv7();
    await sharedPool.query(
      `INSERT INTO bookings (id, user_id, show_id, show_starts_at, status, total_paise, expires_at)
       VALUES ($1, $2, $3, now() + interval '1 day', 'PENDING', 20000, now() - interval '10 seconds')`,
      [expBookingId, uuidv7(), defaultShowId],
    );
    const late = await apiReq(pickUrl(), 'POST', `/internal/bookings/${expBookingId}/confirm`, {
      internal: true,
      body: { paymentId: uuidv7() },
    });
    expect(late.body).toEqual({ outcome: 'LATE', status: 'EXPIRED' });
  });

  it('21. Part 0.1: late confirm on expired PENDING booking expires booking, frees seats, and emits expired + late_payment', async () => {
    const held = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId: uuidv7(),
      idempotencyKey: uuidv7(),
      body: { showId: defaultShowId, seats: ['D8'] },
    });
    expect(held.status).toBe(201);
    const bookingId = held.body.booking.id as string;

    // Force hold past expiry while still PENDING.
    await sharedPool.query(
      `UPDATE bookings SET expires_at = now() - interval '5 seconds' WHERE id = $1`,
      [bookingId],
    );

    const latePaymentId = uuidv7();
    const res = await apiReq(pickUrl(), 'POST', `/internal/bookings/${bookingId}/confirm`, {
      internal: true,
      body: { paymentId: latePaymentId },
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ outcome: 'LATE', status: 'EXPIRED' });

    const bRow = await sharedPool.query<{ status: string; close_reason: string }>(
      'SELECT status, close_reason FROM bookings WHERE id = $1',
      [bookingId],
    );
    expect(bRow.rows[0]).toEqual({ status: 'EXPIRED', close_reason: 'HOLD_EXPIRED' });

    const sRow = await sharedPool.query<{ active: boolean }>(
      'SELECT active FROM booking_seats WHERE booking_id = $1',
      [bookingId],
    );
    expect(sRow.rows[0]?.active).toBe(false);

    const outbox = await sharedPool.query<{ type: string }>(
      `SELECT type FROM outbox WHERE aggregate_id = $1 AND type IN ('booking.expired', 'booking.late_payment') ORDER BY type ASC`,
      [bookingId],
    );
    expect(outbox.rows.map((r) => r.type)).toEqual(['booking.expired', 'booking.late_payment']);
  });

  it('15. cancel: >2h before show -> CANCELLED + booking.cancelled; inside window -> 409 CANCEL_WINDOW_CLOSED', async () => {
    const userId = uuidv7();
    const heldOk = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId,
      idempotencyKey: uuidv7(),
      body: { showId: defaultShowId, seats: ['C8'] },
    });
    await instances[0]!.transitions.confirm(heldOk.body.booking.id, uuidv7());

    const cancelled = await apiReq(
      pickUrl(),
      'POST',
      `/bookings/${heldOk.body.booking.id}/cancel`,
      {
        userId,
      },
    );
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toEqual({ outcome: 'CANCELLED' });

    const outbox = await sharedPool.query<{ type: string }>(
      `SELECT type FROM outbox WHERE aggregate_id = $1 AND type = 'booking.cancelled'`,
      [heldOk.body.booking.id],
    );
    expect(outbox.rows).toHaveLength(1);

    // Inside cancel window (< 120 min)
    const heldLate = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId,
      idempotencyKey: uuidv7(),
      body: { showId: cancelClosedShowId, seats: ['C8'] },
    });
    await instances[0]!.transitions.confirm(heldLate.body.booking.id, uuidv7());
    const deny = await apiReq(pickUrl(), 'POST', `/bookings/${heldLate.body.booking.id}/cancel`, {
      userId,
    });
    expect(deny.status).toBe(409);
    expect(deny.body.error.code).toBe('CANCEL_WINDOW_CLOSED');
  });

  it('16. seat map: booked, held, mine, and expired-as-free all accurate', async () => {
    const userMe = uuidv7();
    const userOther = uuidv7();
    const userBooked = uuidv7();

    const myHold = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId: userMe,
      idempotencyKey: uuidv7(),
      body: { showId: defaultShowId, seats: ['E2'] },
    });
    const otherHold = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId: userOther,
      idempotencyKey: uuidv7(),
      body: { showId: defaultShowId, seats: ['E3'] },
    });
    const booked = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId: userBooked,
      idempotencyKey: uuidv7(),
      body: { showId: defaultShowId, seats: ['E4'] },
    });
    expect(myHold.status).toBe(201);
    expect(otherHold.status).toBe(201);
    await instances[0]!.transitions.confirm(booked.body.booking.id, uuidv7());

    // Insert an expired PENDING booking that should count as free.
    const expId = uuidv7();
    await sharedPool.query(
      `INSERT INTO bookings (id, user_id, show_id, show_starts_at, status, total_paise, expires_at)
       VALUES ($1, $2, $3, now() + interval '1 day', 'PENDING', 20000, now() - interval '5 seconds')`,
      [expId, uuidv7(), defaultShowId],
    );
    await sharedPool.query(
      `INSERT INTO booking_seats (id, booking_id, show_id, seat_code, tier, price_paise, active)
       VALUES ($1, $2, $3, 'E5', 'PRIME', 32000, true)`,
      [uuidv7(), expId, defaultShowId],
    );

    const map = await apiReq(pickUrl(), 'GET', `/shows/${defaultShowId}/seats`, { userId: userMe });
    expect(map.status).toBe(200);
    expect(map.body.booked).toEqual(['E4']);
    expect(map.body.held).toEqual(['E3']);
    expect(map.body.mine).toEqual(['E2']);
  });

  it('17. availability thresholds: 0%, 69%, 70%, 100%', async () => {
    const seedTaken = async (count: number) => {
      await sharedPool.query('TRUNCATE TABLE booking_seats, bookings CASCADE');
      await sharedRedis.del(`avail:${availShowId}`);
      if (count === 0) return;
      const bId = uuidv7();
      await sharedPool.query(
        `INSERT INTO bookings (id, user_id, show_id, show_starts_at, status, total_paise, expires_at)
         VALUES ($1, $2, $3, now() + interval '1 day', 'CONFIRMED', 0, now() + interval '1 hour')`,
        [bId, uuidv7(), availShowId],
      );
      const rows = ['A', 'B', 'C', 'D', 'E'];
      for (let i = 0; i < count; i++) {
        const seatCode = `${rows[Math.floor(i / 20)]!}${(i % 20) + 1}`;
        await sharedPool.query(
          `INSERT INTO booking_seats (id, booking_id, show_id, seat_code, tier, price_paise, active)
           VALUES ($1, $2, $3, $4, 'CLASSIC', 20000, true)`,
          [uuidv7(), bId, availShowId, seatCode],
        );
      }
    };

    await seedTaken(0);
    let r = await apiReq(pickUrl(), 'GET', `/availability?showIds=${availShowId}`);
    expect(r.body[availShowId]).toEqual({ status: 'AVAILABLE', seatsLeft: 100 });

    await seedTaken(69);
    r = await apiReq(pickUrl(), 'GET', `/availability?showIds=${availShowId}`);
    expect(r.body[availShowId]).toEqual({ status: 'AVAILABLE', seatsLeft: 31 });

    await seedTaken(70);
    r = await apiReq(pickUrl(), 'GET', `/availability?showIds=${availShowId}`);
    expect(r.body[availShowId]).toEqual({ status: 'FILLING_FAST', seatsLeft: 30 });

    await seedTaken(100);
    r = await apiReq(pickUrl(), 'GET', `/availability?showIds=${availShowId}`);
    expect(r.body[availShowId]).toEqual({ status: 'SOLD_OUT', seatsLeft: 0 });
  });

  it('18. atomicity: failure before commit leaves zero booking, seat, outbox rows, and releases Redis keys', async () => {
    hooks.beforeHoldCommit = () => {
      throw new Error('Crash before commit');
    };
    const res = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId: uuidv7(),
      idempotencyKey: uuidv7(),
      body: { showId: defaultShowId, seats: ['F2', 'F3'] },
    });
    expect(res.status).toBe(500);

    const b = await sharedPool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM bookings',
    );
    const s = await sharedPool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM booking_seats',
    );
    const o = await sharedPool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM outbox',
    );
    expect(Number(b.rows[0]!.count)).toBe(0);
    expect(Number(s.rows[0]!.count)).toBe(0);
    expect(Number(o.rows[0]!.count)).toBe(0);
    expect(await sharedRedis.exists(seatLockKey(defaultShowId, 'F2'))).toBe(0);
    expect(await sharedRedis.exists(seatLockKey(defaultShowId, 'F3'))).toBe(0);
  });

  it('19. /me/bookings keyset pagination returns every booking once, newest first', async () => {
    const userId = uuidv7();
    const createdIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      const sId = uuidv7();
      shows.set(sId, makeShow(sId));
      const res = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
        userId,
        idempotencyKey: uuidv7(),
        body: { showId: sId, seats: ['B2'] },
      });
      expect(res.status).toBe(201);
      createdIds.push(res.body.booking.id);
      await new Promise((r) => setTimeout(r, 15));
    }

    const walked: string[] = [];
    let cursor: string | null = null;
    do {
      const qs = cursor ? `?limit=2&cursor=${encodeURIComponent(cursor)}` : '?limit=2';
      const page = await apiReq(pickUrl(), 'GET', `/me/bookings${qs}`, { userId });
      expect(page.status).toBe(200);
      for (const item of page.body.items as Array<{
        id: string;
        movieTitle: string;
        theaterName: string;
      }>) {
        walked.push(item.id);
        expect(item.movieTitle).toBe('Monsoon Protocol');
        expect(item.theaterName).toBe('Orion Luxe Cinemas');
      }
      cursor = page.body.nextCursor as string | null;
    } while (cursor);

    expect(walked).toEqual([...createdIds].reverse());
  });

  it('20. Part 0.1 pre-check: rejects without idempotency row, allows reuse after release, and still replays completed key', async () => {
    const winner = uuidv7();
    const loser = uuidv7();
    const winnerKey = uuidv7();
    const loserKey = uuidv7();

    const won = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId: winner,
      idempotencyKey: winnerKey,
      body: { showId: defaultShowId, seats: ['D7'] },
    });
    expect(won.status).toBe(201);

    // Loser hits Redis pre-check -> 409 SEAT_TAKEN with NO idempotency row written.
    const rejected = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId: loser,
      idempotencyKey: loserKey,
      body: { showId: defaultShowId, seats: ['D7'] },
    });
    expect(rejected.status).toBe(409);
    expect(rejected.body.error.code).toBe('SEAT_TAKEN');

    const idemRow = await sharedPool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM idempotency_keys WHERE user_id = $1 AND key = $2',
      [loser, loserKey],
    );
    expect(Number(idemRow.rows[0]!.count)).toBe(0);

    // Winner's completed key is still replayed even while D7 is locked.
    const replayWinner = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId: winner,
      idempotencyKey: winnerKey,
      body: { showId: defaultShowId, seats: ['D7'] },
    });
    expect(replayWinner.status).toBe(201);
    expect(replayWinner.headers.get('idempotent-replayed')).toBe('true');
    expect(replayWinner.body.booking.id).toBe(won.body.booking.id);

    // Release D7 -> loser reusing the previously rejected key now succeeds with 201!
    const rel = await apiReq(pickUrl(), 'DELETE', `/bookings/${won.body.booking.id}/hold`, {
      userId: winner,
    });
    expect(rel.status).toBe(204);

    const retryLoser = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId: loser,
      idempotencyKey: loserKey,
      body: { showId: defaultShowId, seats: ['D7'] },
    });
    expect(retryLoser.status).toBe(201);

    // Completed key replays even after someone else releases & re-holds D7.
    await apiReq(pickUrl(), 'DELETE', `/bookings/${retryLoser.body.booking.id}/hold`, {
      userId: loser,
    });
    const thirdUser = uuidv7();
    await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId: thirdUser,
      idempotencyKey: uuidv7(),
      body: { showId: defaultShowId, seats: ['D7'] },
    });
    const replayAfterRelock = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
      userId: loser,
      idempotencyKey: loserKey,
      body: { showId: defaultShowId, seats: ['D7'] },
    });
    expect(replayAfterRelock.status).toBe(201);
    expect(replayAfterRelock.headers.get('idempotent-replayed')).toBe('true');
    expect(replayAfterRelock.body.booking.id).toBe(retryLoser.body.booking.id);
  });

  it('3. 1,000 concurrent holds on one seat WITH REDIS STOPPED: still exactly 1 winner, redis_bypassed > 0', async () => {
    redisStopped = true;
    await redisContainer.stop();
    await new Promise((r) => setTimeout(r, 250));

    const latencies: number[] = [];
    const t0 = performance.now();
    const results = await Promise.all(
      Array.from({ length: 1000 }, async () => {
        const rs = performance.now();
        const r = await apiReq(pickUrl(), 'POST', '/bookings/hold', {
          userId: uuidv7(),
          idempotencyKey: uuidv7(),
          body: { showId: defaultShowId, seats: ['E9'] },
        });
        latencies.push(performance.now() - rs);
        return r;
      }),
    );
    const durationMs = Math.round(performance.now() - t0);
    latencies.sort((a, b) => a - b);
    const pct = (p: number) =>
      Math.round(
        latencies[Math.min(latencies.length - 1, Math.ceil((p / 100) * latencies.length) - 1)]! *
          10,
      ) / 10;

    const wins = results.filter((r) => r.status === 201);
    const conflicts = results.filter(
      (r) => r.status === 409 && r.body?.error?.code === 'SEAT_TAKEN',
    );
    const others = results.filter((r) => r.status !== 201 && r.status !== 409);

    console.log(
      `[Test 3] 1,000 holds (Redis STOPPED): wins=${wins.length}, 409=${conflicts.length}, other=${others.length}, duration=${durationMs}ms, p50=${pct(50)}ms, p95=${pct(95)}ms, p99=${pct(99)}ms, redis_bypassed=${metricCounts.redis_bypassed ?? 0}, db_conflicts=${metricCounts.db_conflicts ?? 0}`,
    );

    expect(wins).toHaveLength(1);
    expect(conflicts).toHaveLength(999);
    expect(others).toHaveLength(0);
    expect(metricCounts.redis_bypassed ?? 0).toBeGreaterThan(0);

    const active = await sharedPool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM booking_seats WHERE show_id = $1 AND seat_code = $2 AND active',
      [defaultShowId, 'E9'],
    );
    expect(Number(active.rows[0]!.count)).toBe(1);
  });
});
