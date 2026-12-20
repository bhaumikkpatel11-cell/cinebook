import { Writable } from 'node:stream';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createPool, type Pool } from '@cinebook/db';
import { createLogger } from '@cinebook/logger';
import { createMockProviderApp } from '../../mock-payment-provider/src/app.js';
import { createRedis, type RedisClient } from '@cinebook/redis';
import { startPostgres, startRedis, type StartedContainer } from '@cinebook/testing';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runPaymentMigrations } from '../src/db/migrate.js';
import { createProviderClient } from '../src/provider/client.js';
import { createPaymentService, type PaymentService } from '../src/services/payment.service.js';
import { createReconcileWorker } from '../src/workers/reconcile.js';

function silentLogger() {
  return createLogger({
    service: 'reconcile-test',
    level: 'silent',
    destination: new Writable({
      write(_c, _e, cb) {
        cb();
      },
    }),
  });
}

async function listen(server: HttpServer): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

describe('payment-service reconciliation integration', () => {
  let pg: StartedContainer;
  let redisC: StartedContainer;
  let pool: Pool;
  let redis: RedisClient;
  let providerServer: HttpServer;
  let providerUrl: string;
  let providerClearTimers: () => void;
  let bookingServer: HttpServer;
  let bookingUrl: string;
  let paymentService: PaymentService;

  const bookings = new Map<
    string,
    {
      id: string;
      userId: string;
      showId: string;
      status: string;
      totalPaise: number;
      expiresAt: string;
      showStartsAt: string;
    }
  >();
  const logger = silentLogger();
  const INTERNAL_TOKEN = 'test-internal-token-123456';
  const WEBHOOK_SECRET = 'test-webhook-secret-123456';

  beforeAll(async () => {
    [pg, redisC] = await Promise.all([startPostgres(), startRedis()]);
    await runPaymentMigrations(pg.url);
    pool = createPool({ connectionString: pg.url, max: 15, applicationName: 'reconcile-test' });
    redis = createRedis(redisC.url, { name: 'reconcile-test', enableOfflineQueue: true });

    const mockProvider = createMockProviderApp({
      logger,
      webhookSecret: WEBHOOK_SECRET,
      okDelayMs: 50,
      failDelayMs: 50,
      refundDelayMs: 50,
    });
    providerClearTimers = mockProvider.clearTimers;
    providerServer = createServer(mockProvider.app);
    const providerPort = await listen(providerServer);
    providerUrl = `http://127.0.0.1:${providerPort}`;

    bookingServer = createServer((req, res) => {
      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (parsed.pathname === '/internal/bookings') {
        const statusFilter = parsed.searchParams.get('status');
        const items = Array.from(bookings.values())
          .filter((b) => !statusFilter || b.status === statusFilter)
          .map((b) => ({ id: b.id, status: b.status, updatedAt: new Date().toISOString() }));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ items, nextCursor: null }));
        return;
      }
      const m = /^\/internal\/bookings\/([^/]+)$/.exec(parsed.pathname);
      if (m) {
        const b = bookings.get(m[1]!);
        if (!b) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(b));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const bookingPort = await listen(bookingServer);
    bookingUrl = `http://127.0.0.1:${bookingPort}`;

    paymentService = createPaymentService({
      pool,
      providerClient: createProviderClient({ providerUrl }),
      bookingUrl,
      internalToken: INTERNAL_TOKEN,
      selfWebhookUrl: 'http://127.0.0.1:9/never-used',
    });
  });

  beforeEach(async () => {
    bookings.clear();
    await pool.query(
      'TRUNCATE TABLE outbox, processed_events, webhook_events, idempotency_keys, payments',
    );
    await redis.flushall();
  });

  afterAll(async () => {
    providerClearTimers?.();
    await new Promise<void>((resolve) => providerServer?.close(() => resolve()));
    await new Promise<void>((resolve) => bookingServer?.close(() => resolve()));
    await redis?.quit();
    await pool?.end();
    await Promise.all([pg?.stop(), redisC?.stop()]);
  });

  function makeBooking(status = 'PENDING', expiresOffsetMs = 300_000) {
    const id = uuidv7();
    const b = {
      id,
      userId: uuidv7(),
      showId: uuidv7(),
      status,
      totalPaise: 32000,
      expiresAt: new Date(Date.now() + expiresOffsetMs).toISOString(),
      showStartsAt: new Date(Date.now() + 86_400_000).toISOString(),
    };
    bookings.set(id, b);
    return b;
  }

  function makeWorker(
    workerId: string,
    overrides?: Partial<Parameters<typeof createReconcileWorker>[0]>,
  ) {
    return createReconcileWorker({
      pool,
      redis,
      paymentService,
      providerUrl,
      bookingUrl,
      internalToken: INTERNAL_TOKEN,
      logger,
      workerId,
      processingStuckMs: 10,
      createdStuckMs: 10,
      succeededStuckMs: 10,
      ...overrides,
    });
  }

  it('7 & 8. recovers lost scenario via rule 1 and ignores late duplicate real webhook', async () => {
    const booking = makeBooking('PENDING');
    const { payment } = await paymentService.createPayment({
      userId: booking.userId,
      bookingId: booking.id,
      scenario: 'lost',
    });

    // Wait for mock provider to flip lost intent to succeeded (50ms) and exceed short threshold.
    await new Promise((r) => setTimeout(r, 140));

    const worker = makeWorker('recon-1');
    const pass = await worker.runOnce();
    expect(pass.rule1).toBe(1);

    const dbPay = await pool.query<{ status: string }>(
      'SELECT status FROM payments WHERE id = $1',
      [payment.id],
    );
    expect(dbPay.rows[0]?.status).toBe('SUCCEEDED');

    const outboxBefore = await pool.query<{ c: string }>(
      `SELECT count(*)::text AS c FROM outbox WHERE type = 'payment.succeeded' AND aggregate_id = $1`,
      [payment.id],
    );
    expect(outboxBefore.rows[0]?.c).toBe('1');
    expect(Number(await redis.get('metrics:payment:reconciled:1'))).toBe(1);

    // Late real webhook arrives AFTER reconciliation already applied the result.
    const lateWebhookRes = await paymentService.handleWebhook({
      id: `evt_late_${uuidv7()}`,
      type: 'payment.succeeded',
      createdAt: new Date().toISOString(),
      data: {
        intentId: payment.providerRef!,
        reference: payment.id,
        amountPaise: payment.amountPaise,
      },
    });
    expect(lateWebhookRes.ignored).toBe(true);

    const outboxAfter = await pool.query<{ c: string }>(
      `SELECT count(*)::text AS c FROM outbox WHERE type = 'payment.succeeded' AND aggregate_id = $1`,
      [payment.id],
    );
    expect(outboxAfter.rows[0]?.c).toBe('1');
  });

  it('9. settles stuck CREATED payment without intent as FAILED and with intent as SUCCEEDED', async () => {
    // Case A: no intent on provider -> FAILED (NEVER_SUBMITTED) + payment.failed outbox.
    const bMissing = makeBooking('PENDING');
    const pMissingId = uuidv7();
    await pool.query(
      `INSERT INTO payments (id, booking_id, user_id, amount_paise, currency, status, scenario, updated_at)
       VALUES ($1, $2, $3, 32000, 'INR', 'CREATED', 'ok', now() - interval '5 minutes')`,
      [pMissingId, bMissing.id, bMissing.userId],
    );

    // Case B: intent exists on provider with reference = paymentId -> linked and reconciled to SUCCEEDED.
    const bExists = makeBooking('PENDING');
    const pExistsId = uuidv7();
    await pool.query(
      `INSERT INTO payments (id, booking_id, user_id, amount_paise, currency, status, scenario, updated_at)
       VALUES ($1, $2, $3, 32000, 'INR', 'CREATED', 'lost', now() - interval '5 minutes')`,
      [pExistsId, bExists.id, bExists.userId],
    );
    const createdIntent = await createProviderClient({ providerUrl }).createIntent({
      idempotencyKey: pExistsId,
      reference: pExistsId,
      amountPaise: 32000,
      scenario: 'lost',
      webhookUrl: 'http://127.0.0.1:9/never-used',
    });

    await new Promise((r) => setTimeout(r, 120));

    const worker = makeWorker('recon-2');
    const pass = await worker.runOnce();
    expect(pass.rule2).toBe(2);

    const rowMissing = await pool.query<{ status: string; failure_reason: string }>(
      'SELECT status, failure_reason FROM payments WHERE id = $1',
      [pMissingId],
    );
    expect(rowMissing.rows[0]?.status).toBe('FAILED');
    expect(rowMissing.rows[0]?.failure_reason).toBe('NEVER_SUBMITTED');

    const failOutbox = await pool.query<{ c: string }>(
      `SELECT count(*)::text AS c FROM outbox WHERE type = 'payment.failed' AND aggregate_id = $1`,
      [pMissingId],
    );
    expect(failOutbox.rows[0]?.c).toBe('1');

    const rowExists = await pool.query<{ status: string; provider_ref: string }>(
      'SELECT status, provider_ref FROM payments WHERE id = $1',
      [pExistsId],
    );
    expect(rowExists.rows[0]?.provider_ref).toBe(createdIntent.id);
    expect(rowExists.rows[0]?.status).toBe('SUCCEEDED');
  });

  it('10. rule 3 refunds SUCCEEDED+EXPIRED and re-emits payment.succeeded for SUCCEEDED+PENDING', async () => {
    const bForRefund = makeBooking('PENDING');
    const { payment: payRefund } = await paymentService.createPayment({
      userId: bForRefund.userId,
      bookingId: bForRefund.id,
      scenario: 'lost',
    });
    // Flip booking to EXPIRED and payment to SUCCEEDED > threshold.
    bookings.set(bForRefund.id, { ...bForRefund, status: 'EXPIRED' });
    await pool.query(
      `UPDATE payments SET status = 'SUCCEEDED', updated_at = now() - interval '5 minutes' WHERE id = $1`,
      [payRefund.id],
    );

    // Active PENDING booking -> re-emit payment.succeeded.
    const bPending = makeBooking('PENDING', 300_000);
    const payPendingId = uuidv7();
    await pool.query(
      `INSERT INTO payments (id, booking_id, user_id, amount_paise, currency, status, scenario, provider_ref, updated_at)
       VALUES ($1, $2, $3, 32000, 'INR', 'SUCCEEDED', 'lost', 'pi_reemit', now() - interval '5 minutes')`,
      [payPendingId, bPending.id, bPending.userId],
    );

    const worker = makeWorker('recon-3');
    const pass = await worker.runOnce();
    expect(pass.rule3).toBe(2);

    const refundRow = await pool.query<{ status: string }>(
      'SELECT status FROM payments WHERE id = $1',
      [payRefund.id],
    );
    expect(refundRow.rows[0]?.status).toBe('REFUND_PENDING');

    const reemitOutbox = await pool.query<{ c: string }>(
      `SELECT count(*)::text AS c FROM outbox WHERE type = 'payment.succeeded' AND aggregate_id = $1`,
      [payPendingId],
    );
    expect(reemitOutbox.rows[0]?.c).toBe('1');
  });

  it('11. rule 4 flags CONFIRMED booking without paid payment (including zero payment rows) and never auto-repairs', async () => {
    const bAnomaly = makeBooking('CONFIRMED');
    const pFailedId = uuidv7();
    await pool.query(
      `INSERT INTO payments (id, booking_id, user_id, amount_paise, currency, status, scenario)
       VALUES ($1, $2, $3, 32000, 'INR', 'FAILED', 'fail')`,
      [pFailedId, bAnomaly.id, bAnomaly.userId],
    );

    // Part 0.2: CONFIRMED booking with NO payment row at all discovered via GET /internal/bookings.
    const bNoPayment = makeBooking('CONFIRMED');
    void bNoPayment;

    const worker = makeWorker('recon-4');
    const pass = await worker.runOnce();
    expect(pass.rule4).toBe(2);
    expect(Number(await redis.get('metrics:payment:anomalies'))).toBe(2);

    // Ensure nothing was mutated.
    const row = await pool.query<{ status: string }>('SELECT status FROM payments WHERE id = $1', [
      pFailedId,
    ]);
    expect(row.rows[0]?.status).toBe('FAILED');
  });

  it('12. Redis lock ensures only one reconcile worker runs per pass', async () => {
    const w1 = makeWorker('recon-a', { lockTtlMs: 5000 });
    const w2 = makeWorker('recon-b', { lockTtlMs: 5000 });

    // Pre-hold lock to simulate worker A mid-pass.
    await redis.set('lock:reconcile', 'external-holder', 'PX', 5000, 'NX');
    const skipped1 = await w1.runOnce();
    const skipped2 = await w2.runOnce();
    expect(skipped1.skipped).toBe(true);
    expect(skipped2.skipped).toBe(true);

    // Once lock clears, exactly one wins when invoked concurrently.
    await redis.del('lock:reconcile');
    const slowOpt = {
      lockTtlMs: 5000,
      listConfirmedBookingIds: async () => {
        await new Promise((r) => setTimeout(r, 150));
        return [];
      },
    };
    const wSlow1 = makeWorker('recon-s1', slowOpt);
    const wSlow2 = makeWorker('recon-s2', slowOpt);
    const [p1, p2] = await Promise.all([wSlow1.runOnce(), wSlow2.runOnce()]);
    expect([p1.skipped, p2.skipped].filter(Boolean)).toHaveLength(1);
  });
});
