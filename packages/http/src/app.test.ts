import { Writable } from 'node:stream';
import { createLogger } from '@cinebook/logger';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { conflict, createApp, requireAuth, requireRole, trustInternal, validate } from './index.js';

function createSilentLogger() {
  return createLogger({
    service: 'http-test',
    level: 'silent',
    destination: new Writable({
      write(_chunk, _enc, cb) {
        cb();
      },
    }),
  });
}

const INTERNAL_TOKEN = 'test-internal-token-12345';

describe('@cinebook/http', () => {
  const buildApp = (readiness: () => Promise<Record<string, 'ok' | 'fail'>>) =>
    createApp({
      service: 'test-service',
      logger: createSilentLogger(),
      readiness,
      routes(app) {
        app.use(trustInternal(INTERNAL_TOKEN));

        app.post(
          '/echo',
          validate({
            body: z.object({ count: z.number().int().positive() }),
            query: z.object({ filter: z.string().min(1) }),
          }),
          (req, res) => {
            res.json({ body: req.body, query: res.locals.query });
          },
        );

        app.get('/conflict', () => {
          throw conflict('SEAT_TAKEN', 'Seat F7 is already held', { seats: ['F7'] });
        });

        app.get('/crash', () => {
          throw new Error('boom secret detail');
        });

        app.get('/whoami', requireAuth(), (_req, res) => {
          res.json({ auth: res.locals.auth });
        });

        app.get('/admin', requireRole('ADMIN'), (_req, res) => {
          res.json({ ok: true });
        });
      },
    });

  it('serves /health/live and /health/ready (200)', async () => {
    const app = buildApp(async () => ({ db: 'ok', redis: 'ok' }));

    const live = await request(app).get('/health/live');
    expect(live.status).toBe(200);
    expect(live.body).toEqual({ status: 'ok', service: 'test-service' });
    expect(live.headers['x-request-id']).toBeTruthy();

    const ready = await request(app).get('/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.body).toEqual({
      status: 'ok',
      service: 'test-service',
      checks: { db: 'ok', redis: 'ok' },
    });
  });

  it('returns 503 from /health/ready when a dependency fails', async () => {
    const app = buildApp(async () => ({ db: 'ok', redis: 'fail' }));
    const ready = await request(app).get('/health/ready');
    expect(ready.status).toBe(503);
    expect(ready.body).toEqual({
      status: 'fail',
      service: 'test-service',
      checks: { db: 'ok', redis: 'fail' },
    });
  });

  it('echoes incoming x-request-id or generates one', async () => {
    const app = buildApp(async () => ({}));

    const echoed = await request(app).get('/health/live').set('x-request-id', 'custom-req-99');
    expect(echoed.headers['x-request-id']).toBe('custom-req-99');

    const generated = await request(app).get('/health/live');
    expect(generated.headers['x-request-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it('turns Zod validation errors into 400 VALIDATION_FAILED shape and stores query in res.locals', async () => {
    const app = buildApp(async () => ({}));

    const bad = await request(app)
      .post('/echo?filter=active')
      .set('x-request-id', 'val-1')
      .send({ count: -3 });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_FAILED');
    expect(bad.body.error.requestId).toBe('val-1');
    expect(Array.isArray(bad.body.error.details)).toBe(true);

    const ok = await request(app).post('/echo?filter=active').send({ count: 2 });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ body: { count: 2 }, query: { filter: 'active' } });
  });

  it('formats AppError and 404 responses with the spec error shape', async () => {
    const app = buildApp(async () => ({}));

    const c = await request(app).get('/conflict').set('x-request-id', 'req-c');
    expect(c.status).toBe(409);
    expect(c.body).toEqual({
      error: {
        code: 'SEAT_TAKEN',
        message: 'Seat F7 is already held',
        requestId: 'req-c',
        details: { seats: ['F7'] },
      },
    });

    const nf = await request(app).get('/does-not-exist').set('x-request-id', 'req-404');
    expect(nf.status).toBe(404);
    expect(nf.body.error.code).toBe('NOT_FOUND');
    expect(nf.body.error.requestId).toBe('req-404');
  });

  it('hides error details on unknown 500 errors in production', async () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const app = buildApp(async () => ({}));
      const res = await request(app).get('/crash');
      expect(res.status).toBe(500);
      expect(res.body.error.code).toBe('INTERNAL');
      expect(res.body.error.message).toBe('Internal server error');
      expect(JSON.stringify(res.body)).not.toContain('boom secret detail');
      expect(JSON.stringify(res.body)).not.toContain('stack');
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  it('ignores identity headers when x-internal-token is missing or wrong', async () => {
    const app = buildApp(async () => ({}));

    const noToken = await request(app)
      .get('/whoami')
      .set('x-user-id', 'user-1')
      .set('x-user-role', 'ADMIN');
    expect(noToken.status).toBe(401);

    const wrongToken = await request(app)
      .get('/whoami')
      .set('x-internal-token', 'wrong-token')
      .set('x-user-id', 'user-1')
      .set('x-user-role', 'ADMIN');
    expect(wrongToken.status).toBe(401);

    const validUser = await request(app)
      .get('/whoami')
      .set('x-internal-token', INTERNAL_TOKEN)
      .set('x-user-id', 'user-1')
      .set('x-user-role', 'USER');
    expect(validUser.status).toBe(200);
    expect(validUser.body).toEqual({ auth: { userId: 'user-1', role: 'USER' } });

    const forbiddenAdmin = await request(app)
      .get('/admin')
      .set('x-internal-token', INTERNAL_TOKEN)
      .set('x-user-id', 'user-1')
      .set('x-user-role', 'USER');
    expect(forbiddenAdmin.status).toBe(403);

    const okAdmin = await request(app)
      .get('/admin')
      .set('x-internal-token', INTERNAL_TOKEN)
      .set('x-user-id', 'admin-1')
      .set('x-user-role', 'ADMIN');
    expect(okAdmin.status).toBe(200);
  });

  it('skips express.json() body parsing when parseJson is false', async () => {
    const app = createApp({
      service: 'proxy-service',
      logger: createSilentLogger(),
      readiness: async () => ({}),
      parseJson: false,
      routes(router) {
        router.post('/raw', (req, res) => {
          const chunks: Buffer[] = [];
          req.on('data', (chunk: Buffer) => chunks.push(chunk));
          req.on('end', () => {
            res.json({
              hasParsedBody: req.body !== undefined,
              raw: Buffer.concat(chunks).toString('utf8'),
            });
          });
        });
      },
    });

    const res = await request(app).post('/raw').send({ hello: 'world' });
    expect(res.status).toBe(200);
    expect(res.body.hasParsedBody).toBe(false);
    expect(res.body.raw).toBe('{"hello":"world"}');
  });
});
