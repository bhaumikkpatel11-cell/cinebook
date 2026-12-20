import http from 'node:http';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import path from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createAuthApp } from '@cinebook/auth-service/app';
import { createJwtSigner, generateEs256KeyEnv } from '@cinebook/auth-service/jwt';
import { createAuthService } from '@cinebook/auth-service/service';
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
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGatewayApp } from '../src/app.js';
import { createJwtVerifier } from '../src/middleware/jwt.js';
import { createRedisRateLimiter } from '../src/middleware/rate-limit.js';
import authRoutes from '../src/routes.d/auth.routes.js';
import { compileRoutes } from '../src/routes/registry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const authMigrationsDir = path.resolve(__dirname, '../../auth-service/migrations');
const INTERNAL_TOKEN = 'gateway-test-internal-token-123';

function captureLogger(service: string) {
  const lines: string[] = [];
  const logger = createLogger({
    service,
    level: 'info',
    destination: new Writable({
      write(chunk, _enc, cb) {
        lines.push(chunk.toString('utf8'));
        cb();
      },
    }),
  });
  return {
    logger,
    getText: () => lines.join(''),
    clear: () => {
      lines.length = 0;
    },
  };
}

async function getClosedPortUrl(): Promise<string> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${port}`;
}

describe('@cinebook/gateway integration', () => {
  let pgContainer: StartedContainer;
  let redisContainer: StartedContainer;
  let testDb: TestDb;
  let authRedis: RedisClient;
  let gatewayRedis: RedisClient;
  let authServer: ReturnType<ReturnType<typeof createAuthApp>['listen']>;
  let authUrl: string;
  let closedUrl: string;
  let gatewayApp: ReturnType<typeof createGatewayApp>;
  let authLogs: ReturnType<typeof captureLogger>;
  let adminCredentials: { email: string; password: string };
  let authService: Awaited<ReturnType<typeof createAuthService>>;

  beforeAll(async () => {
    [pgContainer, redisContainer] = await Promise.all([startPostgres(), startRedis()]);
    testDb = await createTestDb(pgContainer.url, authMigrationsDir);
    authRedis = createRedis(redisContainer.url, { name: 'gw-test-auth' });
    gatewayRedis = createRedis(redisContainer.url, { name: 'gw-test-gateway' });
    authLogs = captureLogger('auth-service');
    const gwLogs = captureLogger('gateway');

    const keys = await generateEs256KeyEnv();
    const jwtSigner = await createJwtSigner({
      privateKeyBase64: keys.JWT_PRIVATE_KEY,
      publicKeyBase64: keys.JWT_PUBLIC_KEY,
      keyId: keys.JWT_KEY_ID,
      issuer: 'cinebook-auth',
      audience: 'cinebook',
      accessTokenTtlSec: 900,
    });

    authService = await createAuthService({
      pool: testDb.pool,
      jwtSigner,
      refreshTokenTtlDays: 7,
    });

    adminCredentials = { email: 'admin@cinebook.dev', password: 'admin-password-123' };

    const authApp = createAuthApp({
      logger: authLogs.logger,
      pool: testDb.pool,
      redis: authRedis,
      authService,
      internalToken: INTERNAL_TOKEN,
      cookieSecure: false,
      refreshTokenTtlDays: 7,
    });

    authServer = authApp.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => authServer.once('listening', resolve));
    const authAddr = authServer.address() as AddressInfo;
    authUrl = `http://127.0.0.1:${authAddr.port}`;
    closedUrl = await getClosedPortUrl();

    const routes = compileRoutes(
      [
        ...authRoutes,
        {
          method: 'GET',
          path: '/api/down/ping',
          target: 'SERVICE_DOWN_URL',
          auth: 'public',
        },
      ],
      {
        SERVICE_AUTH_URL: authUrl,
        SERVICE_DOWN_URL: closedUrl,
      },
    );

    const jwtVerifier = createJwtVerifier({
      jwksUrl: `${authUrl}/internal/jwks.json`,
      issuer: 'cinebook-auth',
      audience: 'cinebook',
    });

    gatewayApp = createGatewayApp({
      logger: gwLogs.logger,
      redis: gatewayRedis,
      routes,
      internalToken: INTERNAL_TOKEN,
      jwtVerifier,
      rateLimiter: createRedisRateLimiter(gatewayRedis, gwLogs.logger),
      webOrigins: ['http://localhost:5173'],
      trustProxy: 1,
    });
  });

  beforeEach(async () => {
    await testDb.pool.query('TRUNCATE TABLE refresh_tokens, users CASCADE');
    await gatewayRedis.flushall();
    authLogs.clear();
  });

  let redisStopped = false;

  afterAll(async () => {
    await new Promise<void>((resolve) => authServer?.close(() => resolve()));
    if (redisStopped) {
      authRedis?.disconnect();
      gatewayRedis?.disconnect();
    } else {
      await authRedis?.quit();
      await gatewayRedis?.quit();
    }
    await testDb?.drop();
    await pgContainer?.stop();
    if (!redisStopped) {
      await redisContainer?.stop();
    }
  });

  it('1. proxies public signup and passes Set-Cookie through', async () => {
    const res = await request(gatewayApp)
      .post('/api/auth/signup')
      .send({ email: 'gwuser@cinebook.dev', password: 'password123', name: 'GW User' });

    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe('gwuser@cinebook.dev');
    const cookies = Array.isArray(res.headers['set-cookie'])
      ? res.headers['set-cookie'].join(';')
      : String(res.headers['set-cookie']);
    expect(cookies).toContain('cb_refresh=');
    expect(res.headers['ratelimit-limit']).toBe('5');
  });

  it('2. /api/auth/me requires a token and forwards x-user-id when valid', async () => {
    const unauth = await request(gatewayApp).get('/api/auth/me');
    expect(unauth.status).toBe(401);

    const signup = await request(gatewayApp)
      .post('/api/auth/signup')
      .send({ email: 'me@cinebook.dev', password: 'password123', name: 'Me User' });

    const me = await request(gatewayApp)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${signup.body.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.id).toBe(signup.body.user.id);
    expect(me.body.email).toBe('me@cinebook.dev');
  });

  it('3. strips client-sent x-user-id header when no token is provided', async () => {
    const res = await request(gatewayApp)
      .get('/api/auth/me')
      .set('x-user-id', '01960d8a-7f5b-7000-8000-000000000099')
      .set('x-user-role', 'ADMIN');
    expect(res.status).toBe(401);
  });

  it('4. /api/admin/health returns 403 for USER and 200 for ADMIN', async () => {
    await authService.seedUsers({
      adminEmail: adminCredentials.email,
      adminPassword: adminCredentials.password,
      demoEmail: 'demo@cinebook.dev',
      demoPassword: 'demo-password-123',
    });

    const userLogin = await request(gatewayApp)
      .post('/api/auth/login')
      .send({ email: 'demo@cinebook.dev', password: 'demo-password-123' });
    const adminLogin = await request(gatewayApp).post('/api/auth/login').send(adminCredentials);

    const userHealth = await request(gatewayApp)
      .get('/api/admin/health')
      .set('Authorization', `Bearer ${userLogin.body.accessToken}`);
    expect(userHealth.status).toBe(403);

    const adminHealth = await request(gatewayApp)
      .get('/api/admin/health')
      .set('Authorization', `Bearer ${adminLogin.body.accessToken}`);
    expect(adminHealth.status).toBe(200);
    expect(adminHealth.body.auth.status).toBe('ok');
    expect(typeof adminHealth.body.auth.latencyMs).toBe('number');
  });

  it('5. login rate limit returns 429 with Retry-After on the 11th attempt within a minute', async () => {
    for (let i = 1; i <= 10; i++) {
      const res = await request(gatewayApp)
        .post('/api/auth/login')
        .send({ email: 'nobody@cinebook.dev', password: 'wrong-password' });
      expect(res.status).toBe(401);
    }

    const eleventh = await request(gatewayApp)
      .post('/api/auth/login')
      .send({ email: 'nobody@cinebook.dev', password: 'wrong-password' });
    expect(eleventh.status).toBe(429);
    expect(eleventh.headers['retry-after']).toBeDefined();
    expect(eleventh.body.error.code).toBe('RATE_LIMITED');
  });

  it('6. propagates x-request-id into auth-service logs and response header', async () => {
    const reqId = 'trace-req-abc-123';
    const res = await request(gatewayApp)
      .post('/api/auth/signup')
      .set('x-request-id', reqId)
      .send({ email: 'trace@cinebook.dev', password: 'password123', name: 'Trace' });

    expect(res.status).toBe(201);
    expect(res.headers['x-request-id']).toBe(reqId);
    expect(authLogs.getText()).toContain(reqId);
  });

  it('7. opens circuit breaker after 5 upstream failures and fast-fails in < 50ms', async () => {
    for (let i = 0; i < 5; i++) {
      const failRes = await request(gatewayApp).get('/api/down/ping');
      expect(failRes.status).toBe(503);
    }

    const start = performance.now();
    const fastFail = await request(gatewayApp).get('/api/down/ping');
    const elapsedMs = performance.now() - start;

    expect(fastFail.status).toBe(503);
    expect(fastFail.body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(elapsedMs).toBeLessThan(50);
  });

  it('9. round-robins across 3 upstreams, passes x-served-by, and skips a stopped upstream after its breaker opens', async () => {
    const startFake = async (id: string) => {
      const server = http.createServer((_req, res) => {
        res.writeHead(200, {
          'content-type': 'application/json',
          'x-served-by': id,
        });
        res.end(JSON.stringify({ id }));
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as AddressInfo;
      return { server, url: `http://127.0.0.1:${port}` };
    };

    const [f1, f2, f3] = await Promise.all([
      startFake('fake-1'),
      startFake('fake-2'),
      startFake('fake-3'),
    ]);

    try {
      const lbRoutes = compileRoutes(
        [{ method: 'GET', path: '/api/lb/ping', target: 'SERVICE_LB_URL', auth: 'public' }],
        { SERVICE_LB_URL: `${f1.url},${f2.url},${f3.url}` },
      );

      const gwLogs = captureLogger('gateway-lb');
      const lbApp = createGatewayApp({
        logger: gwLogs.logger,
        redis: gatewayRedis,
        routes: lbRoutes,
        internalToken: INTERNAL_TOKEN,
        jwtVerifier: createJwtVerifier({
          jwksUrl: `${authUrl}/internal/jwks.json`,
          issuer: 'cinebook-auth',
          audience: 'cinebook',
        }),
        rateLimiter: createRedisRateLimiter(gatewayRedis, gwLogs.logger),
        webOrigins: ['http://localhost:5173'],
        trustProxy: 1,
        circuitBreakerOptions: { failureThreshold: 2, windowMs: 10_000, openDurationMs: 15_000 },
      });

      const counts = new Map<string, number>();
      for (let i = 0; i < 30; i++) {
        const res = await request(lbApp).get('/api/lb/ping');
        expect(res.status).toBe(200);
        const servedBy = String(res.headers['x-served-by']);
        counts.set(servedBy, (counts.get(servedBy) ?? 0) + 1);
      }

      expect(counts.get('fake-1')).toBe(10);
      expect(counts.get('fake-2')).toBe(10);
      expect(counts.get('fake-3')).toBe(10);

      // Stop fake-2 and trip its per-upstream circuit breaker (threshold = 2).
      await new Promise<void>((resolve) => f2.server.close(() => resolve()));
      let failedCount = 0;
      for (let i = 0; i < 9; i++) {
        const res = await request(lbApp).get('/api/lb/ping');
        if (res.status >= 500) failedCount += 1;
      }
      expect(failedCount).toBe(2);

      // Now fake-2's breaker is OPEN — all subsequent requests succeed on fake-1 and fake-3.
      const afterCounts = new Map<string, number>();
      for (let i = 0; i < 20; i++) {
        const res = await request(lbApp).get('/api/lb/ping');
        expect(res.status).toBe(200);
        const servedBy = String(res.headers['x-served-by']);
        afterCounts.set(servedBy, (afterCounts.get(servedBy) ?? 0) + 1);
      }
      expect(afterCounts.get('fake-1')).toBe(10);
      expect(afterCounts.get('fake-3')).toBe(10);
      expect(afterCounts.get('fake-2') ?? 0).toBe(0);
    } finally {
      await Promise.all([
        new Promise<void>((resolve) => f1.server.close(() => resolve())),
        new Promise<void>((resolve) => f2.server.close(() => resolve())),
        new Promise<void>((resolve) => f3.server.close(() => resolve())),
      ]);
    }
  });

  it('8. fails open when Redis is stopped', async () => {
    redisStopped = true;
    await redisContainer.stop();
    // Wait briefly so ioredis sees the dead socket cleanly.
    await new Promise((resolve) => setTimeout(resolve, 200));
    const res = await request(gatewayApp)
      .post('/api/auth/signup')
      .send({ email: 'failopen@cinebook.dev', password: 'password123', name: 'FailOpen' });
    expect(res.status).toBe(201);
  });
});
