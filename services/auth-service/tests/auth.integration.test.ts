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
import { createLocalJWKSet, jwtVerify } from 'jose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAuthApp } from '../src/app.js';
import { createJwtSigner, generateEs256KeyEnv } from '../src/lib/jwt.js';
import { createAuthService, type AuthService } from '../src/services/auth.service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '../migrations');
const INTERNAL_TOKEN = 'test-internal-token-12345';

function silentLogger() {
  return createLogger({
    service: 'auth-test',
    level: 'silent',
    destination: new Writable({
      write(_c, _e, cb) {
        cb();
      },
    }),
  });
}

function extractRefreshCookie(setCookie: string[] | string | undefined): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const line = list.find((item) => item.startsWith('cb_refresh='));
  if (!line) throw new Error('cb_refresh cookie not found');
  return line.split(';')[0]!;
}

describe('@cinebook/auth-service integration', () => {
  let pgContainer: StartedContainer;
  let redisContainer: StartedContainer;
  let testDb: TestDb;
  let redis: RedisClient;
  let authService: AuthService;
  let app: ReturnType<typeof createAuthApp>;

  beforeAll(async () => {
    [pgContainer, redisContainer] = await Promise.all([startPostgres(), startRedis()]);
    testDb = await createTestDb(pgContainer.url, migrationsDir);
    redis = createRedis(redisContainer.url, { name: 'auth-integration-test' });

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

    app = createAuthApp({
      logger: silentLogger(),
      pool: testDb.pool,
      redis,
      authService,
      internalToken: INTERNAL_TOKEN,
      cookieSecure: false,
      refreshTokenTtlDays: 7,
    });
  });

  beforeEach(async () => {
    await testDb.pool.query('TRUNCATE TABLE refresh_tokens, users CASCADE');
  });

  afterAll(async () => {
    await redis?.quit();
    await testDb?.drop();
    await Promise.all([pgContainer?.stop(), redisContainer?.stop()]);
  });

  it('1. signup returns 201, sets refresh cookie, and token verifies against JWKS', async () => {
    const signup = await request(app)
      .post('/auth/signup')
      .send({ email: 'alice@cinebook.dev', password: 'password123', name: 'Alice' });

    expect(signup.status).toBe(201);
    expect(signup.body.user.email).toBe('alice@cinebook.dev');
    expect(signup.body.user.role).toBe('USER');
    expect(signup.body.expiresIn).toBe(900);

    const cookie = extractRefreshCookie(signup.headers['set-cookie']);
    expect(cookie).toContain('cb_refresh=');
    const cookieHeader = Array.isArray(signup.headers['set-cookie'])
      ? signup.headers['set-cookie'].join(';')
      : String(signup.headers['set-cookie']);
    expect(cookieHeader).toContain('HttpOnly');
    expect(cookieHeader).toContain('Path=/api/auth');

    const jwksRes = await request(app).get('/internal/jwks.json');
    expect(jwksRes.status).toBe(200);
    const jwks = createLocalJWKSet(jwksRes.body);
    const verified = await jwtVerify(signup.body.accessToken, jwks, {
      issuer: 'cinebook-auth',
      audience: 'cinebook',
    });
    expect(verified.payload.sub).toBe(signup.body.user.id);
    expect(verified.payload.role).toBe('USER');
  });

  it('2. duplicate signup returns 409 EMAIL_TAKEN (case-insensitive)', async () => {
    const first = await request(app)
      .post('/auth/signup')
      .send({ email: 'bob@cinebook.dev', password: 'password123', name: 'Bob' });
    expect(first.status).toBe(201);

    const dup = await request(app)
      .post('/auth/signup')
      .send({ email: 'BOB@cinebook.dev', password: 'password123', name: 'Bob 2' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('3. login wrong password and unknown email both return 401 with identical error body', async () => {
    await request(app)
      .post('/auth/signup')
      .send({ email: 'carol@cinebook.dev', password: 'password123', name: 'Carol' });

    const wrongPw = await request(app)
      .post('/auth/login')
      .set('x-request-id', 'same-req-id')
      .send({ email: 'carol@cinebook.dev', password: 'wrong-password' });
    const unknownEmail = await request(app)
      .post('/auth/login')
      .set('x-request-id', 'same-req-id')
      .send({ email: 'nobody@cinebook.dev', password: 'wrong-password' });

    expect(wrongPw.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPw.body).toEqual(unknownEmail.body);
    expect(wrongPw.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('4. refresh rotates tokens: old token rejected afterwards, new one works', async () => {
    const signup = await request(app)
      .post('/auth/signup')
      .send({ email: 'dave@cinebook.dev', password: 'password123', name: 'Dave' });
    const tokenA = extractRefreshCookie(signup.headers['set-cookie']);

    const rot1 = await request(app).post('/auth/refresh').set('Cookie', tokenA);
    expect(rot1.status).toBe(200);
    const tokenB = extractRefreshCookie(rot1.headers['set-cookie']);
    expect(tokenB).not.toBe(tokenA);

    const rot2 = await request(app).post('/auth/refresh').set('Cookie', tokenB);
    expect(rot2.status).toBe(200);
    expect(extractRefreshCookie(rot2.headers['set-cookie'])).not.toBe(tokenB);

    const replayA = await request(app).post('/auth/refresh').set('Cookie', tokenA);
    expect(replayA.status).toBe(401);
    expect(replayA.body.error.code).toBe('REFRESH_REUSED');
  });

  it('5. reuse detection revokes the entire token family', async () => {
    const signup = await request(app)
      .post('/auth/signup')
      .send({ email: 'eve@cinebook.dev', password: 'password123', name: 'Eve' });
    const tokenA = extractRefreshCookie(signup.headers['set-cookie']);

    const rot1 = await request(app).post('/auth/refresh').set('Cookie', tokenA);
    expect(rot1.status).toBe(200);
    const tokenB = extractRefreshCookie(rot1.headers['set-cookie']);

    // Replay A -> 401 REFRESH_REUSED and family (including B) revoked.
    const reuse = await request(app).post('/auth/refresh').set('Cookie', tokenA);
    expect(reuse.status).toBe(401);
    expect(reuse.body.error.code).toBe('REFRESH_REUSED');

    // Presenting B must now fail too.
    const useB = await request(app).post('/auth/refresh').set('Cookie', tokenB);
    expect(useB.status).toBe(401);
    expect(useB.body.error.code).toBe('REFRESH_REUSED');
  });

  it('6. parallel refresh race (10 concurrent calls) yields exactly 1 x 200 and 9 x 401', async () => {
    const signup = await request(app)
      .post('/auth/signup')
      .send({ email: 'race@cinebook.dev', password: 'password123', name: 'Racer' });
    const tokenA = extractRefreshCookie(signup.headers['set-cookie']);

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => request(app).post('/auth/refresh').set('Cookie', tokenA)),
    );

    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 401)).toHaveLength(9);
  });

  it('7. logout revokes the refresh token family', async () => {
    const signup = await request(app)
      .post('/auth/signup')
      .send({ email: 'frank@cinebook.dev', password: 'password123', name: 'Frank' });
    const tokenA = extractRefreshCookie(signup.headers['set-cookie']);

    const logout = await request(app).post('/auth/logout').set('Cookie', tokenA);
    expect(logout.status).toBe(204);

    const after = await request(app).post('/auth/refresh').set('Cookie', tokenA);
    expect(after.status).toBe(401);
  });

  it('8. /auth/me requires valid internal identity headers', async () => {
    const signup = await request(app)
      .post('/auth/signup')
      .send({ email: 'grace@cinebook.dev', password: 'password123', name: 'Grace' });
    const userId = signup.body.user.id;

    const noHeaders = await request(app).get('/auth/me');
    expect(noHeaders.status).toBe(401);

    const badToken = await request(app)
      .get('/auth/me')
      .set('x-internal-token', 'bad')
      .set('x-user-id', userId);
    expect(badToken.status).toBe(401);

    const ok = await request(app)
      .get('/auth/me')
      .set('x-internal-token', INTERNAL_TOKEN)
      .set('x-user-id', userId)
      .set('x-user-role', 'USER');
    expect(ok.status).toBe(200);
    expect(ok.body.email).toBe('grace@cinebook.dev');

    const internalUser = await request(app)
      .get(`/internal/users/${userId}`)
      .set('x-internal-token', INTERNAL_TOKEN);
    expect(internalUser.status).toBe(200);
    expect(internalUser.body.id).toBe(userId);
  });

  it('9. seeding is idempotent across repeated invocations', async () => {
    const params = {
      adminEmail: 'admin@cinebook.dev',
      adminPassword: 'admin-password-1',
      demoEmail: 'demo@cinebook.dev',
      demoPassword: 'demo-password-1',
    };

    await authService.seedUsers(params);
    await authService.seedUsers(params);

    const res = await testDb.pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM users WHERE role = 'ADMIN'",
    );
    expect(res.rows[0]?.count).toBe('1');
  });
});
