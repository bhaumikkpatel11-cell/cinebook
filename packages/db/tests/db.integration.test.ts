import { createTestDb, startPostgres, type StartedContainer, type TestDb } from '@cinebook/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkDb, createPool, withTransaction, type Pool } from '../src/index.js';

function createBarrier(count: number) {
  let arrived = 0;
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return async () => {
    arrived += 1;
    if (arrived >= count) {
      release();
    }
    await promise;
  };
}

describe('@cinebook/db integration', () => {
  let pgContainer: StartedContainer;
  let testDb: TestDb;
  let pool: Pool;

  beforeAll(async () => {
    pgContainer = await startPostgres();
    testDb = await createTestDb(pgContainer.url);
    pool = createPool({
      connectionString: testDb.url,
      max: 10,
      statementTimeoutMs: 5000,
      lockTimeoutMs: 3000,
      applicationName: 'db-integration-test',
    });
    await pool.query('CREATE TABLE items (id int PRIMARY KEY, val int NOT NULL)');
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE TABLE items');
  });

  afterAll(async () => {
    await pool?.end();
    await testDb?.drop();
    await pgContainer?.stop();
  });

  it('checkDb returns ok and pool enforces session timeouts', async () => {
    expect(await checkDb(pool)).toBe('ok');

    const res = await pool.query<{
      statement_timeout: string;
      lock_timeout: string;
      idle_in_transaction_session_timeout: string;
    }>(
      `SELECT
        current_setting('statement_timeout') AS statement_timeout,
        current_setting('lock_timeout') AS lock_timeout,
        current_setting('idle_in_transaction_session_timeout') AS idle_in_transaction_session_timeout`,
    );

    expect(res.rows[0]?.statement_timeout).toBe('5s');
    expect(res.rows[0]?.lock_timeout).toBe('3s');
    expect(res.rows[0]?.idle_in_transaction_session_timeout).toBe('10s');
  });

  it('commits successful transactions', async () => {
    await withTransaction(pool, async (client) => {
      await client.query('INSERT INTO items (id, val) VALUES (1, 100)');
    });

    const res = await pool.query<{ val: number }>('SELECT val FROM items WHERE id = 1');
    expect(res.rows[0]?.val).toBe(100);
  });

  it('rolls back on thrown error', async () => {
    await expect(
      withTransaction(pool, async (client) => {
        await client.query('INSERT INTO items (id, val) VALUES (2, 200)');
        throw new Error('force rollback');
      }),
    ).rejects.toThrow('force rollback');

    const res = await pool.query('SELECT * FROM items WHERE id = 2');
    expect(res.rowCount).toBe(0);
  });

  it('retries and succeeds on an injected 40P01 deadlock error', async () => {
    let attempts = 0;

    const result = await withTransaction(
      pool,
      async (client) => {
        attempts += 1;
        await client.query('INSERT INTO items (id, val) VALUES (3, $1)', [attempts]);
        if (attempts === 1) {
          const err = Object.assign(new Error('deadlock detected'), { code: '40P01' });
          throw err;
        }
        return 'recovered';
      },
      { retries: 3, baseDelayMs: 5 },
    );

    expect(result).toBe('recovered');
    expect(attempts).toBe(2);

    const res = await pool.query<{ val: number }>('SELECT val FROM items WHERE id = 3');
    expect(res.rows[0]?.val).toBe(2);
  });

  it('recovers from a real deadlock between two transactions locking rows in opposite order', async () => {
    await pool.query('INSERT INTO items (id, val) VALUES (1, 0), (2, 0)');
    const waitBoth = createBarrier(2);

    let tx1Attempts = 0;
    let tx2Attempts = 0;

    const tx1 = withTransaction(
      pool,
      async (client) => {
        tx1Attempts += 1;
        await client.query('SELECT val FROM items WHERE id = 1 FOR UPDATE');
        if (tx1Attempts === 1) await waitBoth();
        await client.query('UPDATE items SET val = val + 1 WHERE id = 2');
        await client.query('UPDATE items SET val = val + 1 WHERE id = 1');
      },
      { retries: 3, baseDelayMs: 10 },
    );

    const tx2 = withTransaction(
      pool,
      async (client) => {
        tx2Attempts += 1;
        await client.query('SELECT val FROM items WHERE id = 2 FOR UPDATE');
        if (tx2Attempts === 1) await waitBoth();
        await client.query('UPDATE items SET val = val + 10 WHERE id = 1');
        await client.query('UPDATE items SET val = val + 10 WHERE id = 2');
      },
      { retries: 3, baseDelayMs: 10 },
    );

    await Promise.all([tx1, tx2]);

    // Exactly one transaction hit deadlock and retried, so total attempts >= 3.
    expect(tx1Attempts + tx2Attempts).toBeGreaterThanOrEqual(3);

    const res = await pool.query<{ id: number; val: number }>(
      'SELECT id, val FROM items ORDER BY id',
    );
    expect(res.rows).toEqual([
      { id: 1, val: 11 },
      { id: 2, val: 11 },
    ]);
  });
});
