import { Writable } from 'node:stream';
import { STREAM_DLQ } from '@cinebook/contracts/events';
import { createPool, type Pool } from '@cinebook/db';
import { createLogger } from '@cinebook/logger';
import { createRedis, type RedisClient } from '@cinebook/redis';
import { startPostgres, startRedis, type StartedContainer } from '@cinebook/testing';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createConsumer, createOutboxRelay } from '../src/index.js';

function silentLogger() {
  return createLogger({
    service: 'events-test',
    level: 'silent',
    destination: new Writable({
      write(_c, _e, cb) {
        cb();
      },
    }),
  });
}

async function waitFor(fn: () => Promise<boolean>, timeoutMs = 10_000, stepMs = 50) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

function makeHeldEvent(bookingId: string) {
  return {
    eventId: uuidv7(),
    type: 'booking.held' as const,
    occurredAt: new Date().toISOString(),
    aggregateId: bookingId,
    version: 1 as const,
    payload: {
      bookingId,
      showId: uuidv7(),
      userId: uuidv7(),
      seats: ['A1'],
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      totalPaise: 20000,
    },
  };
}

describe('@cinebook/events integration', () => {
  let pg: StartedContainer;
  let redisC: StartedContainer;
  let pool: Pool;
  let redis: RedisClient;
  const logger = silentLogger();

  beforeAll(async () => {
    [pg, redisC] = await Promise.all([startPostgres(), startRedis()]);
    pool = createPool({ connectionString: pg.url, max: 15, applicationName: 'events-test' });
    redis = createRedis(redisC.url, { name: 'events-test' });

    await pool.query(`
      CREATE TABLE outbox (
        id uuid PRIMARY KEY,
        aggregate_id uuid NOT NULL,
        type text NOT NULL,
        payload jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        published_at timestamptz
      );
      CREATE TABLE processed_events (
        event_id uuid PRIMARY KEY,
        processed_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE side_effects (
        id uuid PRIMARY KEY,
        event_id uuid NOT NULL,
        note text NOT NULL
      );
    `);
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE TABLE outbox, processed_events, side_effects');
    await redis.flushall();
  });

  afterAll(async () => {
    await redis?.quit();
    await pool?.end();
    await Promise.all([pg?.stop(), redisC?.stop()]);
  });

  it('1. publishes every outbox row once; two concurrent relays never publish the same row twice', async () => {
    const stream = 'stream:test-1';
    for (let i = 0; i < 20; i++) {
      const ev = makeHeldEvent(uuidv7());
      await pool.query(
        'INSERT INTO outbox (id, aggregate_id, type, payload) VALUES ($1, $2, $3, $4::jsonb)',
        [ev.eventId, ev.aggregateId, ev.type, JSON.stringify(ev)],
      );
    }

    const r1 = createOutboxRelay({ pool, redis, stream, logger, batchSize: 10 });
    const r2 = createOutboxRelay({ pool, redis, stream, logger, batchSize: 10 });

    const [c1, c2] = await Promise.all([r1.runOnce(), r2.runOnce()]);
    expect(c1 + c2).toBe(20);
    expect(await redis.xlen(stream)).toBe(20);
    expect(await r1.outboxLagMs()).toBe(0);
  });

  it('2. crash between XADD and commit duplicates stream message, but consumer side effect happens once', async () => {
    const stream = 'stream:test-2';
    const ev = makeHeldEvent(uuidv7());
    await pool.query(
      'INSERT INTO outbox (id, aggregate_id, type, payload) VALUES ($1, $2, $3, $4::jsonb)',
      [ev.eventId, ev.aggregateId, ev.type, JSON.stringify(ev)],
    );

    let crashOnce = true;
    const relay = createOutboxRelay({
      pool,
      redis,
      stream,
      logger,
      beforeCommit: async () => {
        if (crashOnce) {
          crashOnce = false;
          throw new Error('simulated crash after XADD before COMMIT');
        }
      },
    });

    await expect(relay.runOnce()).rejects.toThrow('simulated crash');
    // Retry succeeds -> row published a second time to stream!
    expect(await relay.runOnce()).toBe(1);
    expect(await redis.xlen(stream)).toBe(2);

    const consumer = createConsumer({
      redis,
      pool,
      stream,
      group: 'g-dedupe',
      consumer: 'c1',
      logger,
      blockMs: 500,
      handlers: {
        'booking.held': async (event, client) => {
          await client.query('INSERT INTO side_effects (id, event_id, note) VALUES ($1, $2, $3)', [
            uuidv7(),
            event.eventId,
            'processed',
          ]);
        },
      },
    });
    await consumer.start();
    try {
      await waitFor(async () => {
        const p = (await redis.xpending(stream, 'g-dedupe')) as [number];
        const r = await pool.query<{ c: string }>('SELECT count(*)::text AS c FROM side_effects');
        return Number(p[0]) === 0 && Number(r.rows[0]?.c) === 1;
      });
      const r = await pool.query<{ c: string }>('SELECT count(*)::text AS c FROM side_effects');
      expect(r.rows[0]?.c).toBe('1');
    } finally {
      await consumer.stop();
    }
  });

  it('3. handler that always throws is retried 5 times then moved to stream:dlq and acked', async () => {
    const stream = 'stream:test-3';
    const ev = makeHeldEvent(uuidv7());
    await redis.xadd(stream, '*', 'event', JSON.stringify(ev));

    let attempts = 0;
    const consumer = createConsumer({
      redis,
      pool,
      stream,
      group: 'g-dlq',
      consumer: 'c1',
      logger,
      maxDeliveries: 5,
      claimIdleMs: 50,
      claimIntervalMs: 80,
      blockMs: 300,
      handlers: {
        'booking.held': async () => {
          attempts += 1;
          throw new Error('permanent boom');
        },
      },
    });
    await consumer.start();
    try {
      await waitFor(async () => {
        return (await redis.xlen(STREAM_DLQ)) === 1;
      }, 10_000);
      expect(attempts).toBe(5);
      const pending = (await redis.xpending(stream, 'g-dlq')) as [number];
      expect(Number(pending[0])).toBe(0);
    } finally {
      await consumer.stop();
    }
  });

  it('4. crashed consumer holding pending messages is rescued by another consumer via XAUTOCLAIM', async () => {
    const stream = 'stream:test-4';
    const ev = makeHeldEvent(uuidv7());
    await redis.xadd(stream, '*', 'event', JSON.stringify(ev));

    // Simulate consumer "dead-1" claiming the message and crashing before XACK.
    await redis.xgroup('CREATE', stream, 'g-rescue', '0', 'MKSTREAM');
    const claimed = await redis.xreadgroup(
      'GROUP',
      'g-rescue',
      'dead-1',
      'COUNT',
      1,
      'STREAMS',
      stream,
      '>',
    );
    expect(claimed).toBeTruthy();

    await new Promise((r) => setTimeout(r, 120));

    let processedBySurvivor = 0;
    const survivor = createConsumer({
      redis,
      pool,
      stream,
      group: 'g-rescue',
      consumer: 'survivor-2',
      logger,
      claimIdleMs: 50,
      claimIntervalMs: 80,
      blockMs: 300,
      handlers: {
        'booking.held': async (event, client) => {
          processedBySurvivor += 1;
          await client.query('INSERT INTO side_effects (id, event_id, note) VALUES ($1, $2, $3)', [
            uuidv7(),
            event.eventId,
            'rescued',
          ]);
        },
      },
    });
    await survivor.start();
    try {
      await waitFor(async () => processedBySurvivor === 1, 10_000);
      const pending = (await redis.xpending(stream, 'g-rescue')) as [number];
      expect(Number(pending[0])).toBe(0);
    } finally {
      await survivor.stop();
    }
  });

  it('5. graceful stop waits for an in-flight handler to finish', async () => {
    const stream = 'stream:test-5';
    const ev = makeHeldEvent(uuidv7());
    await redis.xadd(stream, '*', 'event', JSON.stringify(ev));

    let started = false;
    let finished = false;
    const consumer = createConsumer({
      redis,
      pool,
      stream,
      group: 'g-stop',
      consumer: 'c1',
      logger,
      blockMs: 300,
      handlers: {
        'booking.held': async () => {
          started = true;
          await new Promise((r) => setTimeout(r, 250));
          finished = true;
        },
      },
    });

    await consumer.start();
    await waitFor(async () => started, 5_000);
    await consumer.stop();
    expect(finished).toBe(true);
  });

  it('6. inbox-less mode (no pool) runs handler without processed_events dedupe and acks', async () => {
    const stream = 'stream:test-6';
    const ev = makeHeldEvent(uuidv7());
    // Push the exact same event twice; without a DB pool both deliveries run and ack.
    await redis.xadd(stream, '*', 'event', JSON.stringify(ev));
    await redis.xadd(stream, '*', 'event', JSON.stringify(ev));

    const seen: string[] = [];
    const consumer = createConsumer({
      redis,
      stream,
      group: 'g-stateless',
      consumer: 'c1',
      logger,
      blockMs: 300,
      handlers: {
        'booking.held': async (event) => {
          seen.push(event.eventId);
        },
      },
    });

    await consumer.start();
    try {
      await waitFor(async () => {
        const p = (await redis.xpending(stream, 'g-stateless')) as [number];
        return seen.length === 2 && Number(p[0]) === 0;
      });
      expect(seen).toEqual([ev.eventId, ev.eventId]);
    } finally {
      await consumer.stop();
    }
  });
});
