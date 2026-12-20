import { createPool, type Pool } from '@cinebook/db';
import { createRedis, type RedisClient } from '@cinebook/redis';
import { startPostgres, startRedis, type StartedContainer } from '@cinebook/testing';
import express from 'express';
import request from 'supertest';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPaymentAdminRouter } from '../src/admin/router.js';
import { runPaymentMigrations } from '../src/db/migrate.js';

const INTERNAL_TOKEN = 'test-pay-admin-internal-123456';

describe('payment-service admin stats integration', () => {
  let pg: StartedContainer;
  let redisC: StartedContainer;
  let pool: Pool;
  let redis: RedisClient;
  let app: express.Express;

  beforeAll(async () => {
    [pg, redisC] = await Promise.all([startPostgres(), startRedis()]);
    await runPaymentMigrations(pg.url);
    pool = createPool({ connectionString: pg.url, max: 10, applicationName: 'pay-admin-test' });
    redis = createRedis(redisC.url, { name: 'pay-admin-test', enableOfflineQueue: true });

    app = express();
    app.use(express.json());
    app.use(createPaymentAdminRouter({ pool, redis, internalToken: INTERNAL_TOKEN }));
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE TABLE payments');
    await redis.flushall();
  });

  afterAll(async () => {
    await redis?.quit();
    await pool?.end();
    await Promise.all([pg?.stop(), redisC?.stop()]);
  });

  it('aggregates revenue/refunds today and defaults missing Redis counters to 0', async () => {
    await pool.query(
      `INSERT INTO payments (id, booking_id, user_id, amount_paise, currency, status, scenario)
       VALUES ($1, $2, $3, 64000, 'INR', 'SUCCEEDED', 'ok'),
              ($4, $5, $6, 20000, 'INR', 'FAILED', 'fail'),
              ($7, $8, $9, 32000, 'INR', 'REFUNDED', 'ok')`,
      [uuidv7(), uuidv7(), uuidv7(), uuidv7(), uuidv7(), uuidv7(), uuidv7(), uuidv7(), uuidv7()],
    );

    const res = await request(app).get('/admin/stats').set({
      'x-internal-token': INTERNAL_TOKEN,
      'x-user-id': uuidv7(),
      'x-user-role': 'ADMIN',
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      revenueTodayPaise: 64000,
      refundsTodayPaise: 32000,
      paymentsToday: { succeeded: 1, failed: 1, refunded: 1 },
      reconciled: { rule1: 0, rule2: 0, rule3: 0 },
      anomalies: 0,
    });
  });
});
