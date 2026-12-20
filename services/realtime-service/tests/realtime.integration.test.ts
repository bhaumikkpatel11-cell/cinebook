import { Writable } from 'node:stream';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { STREAM_BOOKING } from '@cinebook/contracts/events';
import { createLogger } from '@cinebook/logger';
import { createRedis, type RedisClient } from '@cinebook/redis';
import { startRedis, type StartedContainer } from '@cinebook/testing';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRealtimeRuntime, type RealtimeRuntime } from '../src/app.js';

function silentLogger() {
  return createLogger({
    service: 'realtime-test',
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

async function waitFor(fn: () => boolean | Promise<boolean>, timeoutMs = 8000, stepMs = 40) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

function connectSocket(port: number, token?: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const socket = createClient(`http://127.0.0.1:${port}`, {
      path: '/socket.io',
      transports: ['websocket'],
      reconnection: false,
      auth: token ? { token } : undefined,
    });
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Socket connect timed out'));
    }, 5000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function emitJoin(socket: ClientSocket, showId: unknown): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    socket.emit('show:join', { showId }, (resp: { ok: boolean; error?: string }) => {
      resolve(resp);
    });
  });
}

describe('realtime-service integration', () => {
  let redisC: StartedContainer;
  let redis1: RedisClient;
  let redis2: RedisClient;
  let publisher: RedisClient;
  let jwksServer: HttpServer;
  let jwksUrl: string;
  let privateKey: CryptoKey;
  let rt1: RealtimeRuntime;
  let rt2: RealtimeRuntime;
  let port1: number;
  let port2: number;
  const logger = silentLogger();

  beforeAll(async () => {
    const kp = await generateKeyPair('ES256');
    privateKey = kp.privateKey;
    const publicJwk = await exportJWK(kp.publicKey);
    publicJwk.kid = 'test-kid';
    publicJwk.alg = 'ES256';
    publicJwk.use = 'sig';

    jwksServer = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ keys: [publicJwk] }));
    });
    const jwksPort = await listen(jwksServer);
    jwksUrl = `http://127.0.0.1:${jwksPort}/.well-known/jwks.json`;

    redisC = await startRedis();
    redis1 = createRedis(redisC.url, { name: 'rt-1-test', enableOfflineQueue: true });
    redis2 = createRedis(redisC.url, { name: 'rt-2-test', enableOfflineQueue: true });
    publisher = createRedis(redisC.url, { name: 'rt-pub-test', enableOfflineQueue: true });

    rt1 = createRealtimeRuntime({
      instanceId: 'rt-1',
      logger,
      redis: redis1,
      authJwksUrl: jwksUrl,
      jwtIssuer: 'cinebook-auth',
      jwtAudience: 'cinebook-api',
      viewerThrottleMs: 100,
      eventsPerSec: 6,
      consumerGroup: 'realtime-test',
      consumerBlockMs: 250,
    });
    rt2 = createRealtimeRuntime({
      instanceId: 'rt-2',
      logger,
      redis: redis2,
      authJwksUrl: jwksUrl,
      jwtIssuer: 'cinebook-auth',
      jwtAudience: 'cinebook-api',
      viewerThrottleMs: 100,
      eventsPerSec: 6,
      consumerGroup: 'realtime-test',
      consumerBlockMs: 250,
    });

    await rt1.start();
    await rt2.start();
    port1 = await listen(rt1.httpServer);
    port2 = await listen(rt2.httpServer);
  });

  beforeEach(async () => {
    await publisher.del(STREAM_BOOKING);
  });

  afterAll(async () => {
    await rt1?.close();
    await rt2?.close();
    await Promise.all([
      redis1?.quit().catch(() => undefined),
      redis2?.quit().catch(() => undefined),
      publisher?.quit().catch(() => undefined),
    ]);
    await new Promise<void>((resolve) => jwksServer?.close(() => resolve()));
    await redisC?.stop();
  });

  it('1. broadcasts booking.held as seat.locked across both instances without userId/bookingId', async () => {
    const showId = uuidv7();
    const userId = uuidv7();
    const bookingId = uuidv7();
    const clientA = await connectSocket(port1);
    const clientB = await connectSocket(port2);

    try {
      const receivedA: Array<Record<string, unknown>> = [];
      const receivedB: Array<Record<string, unknown>> = [];
      clientA.on('seat.locked', (p: Record<string, unknown>) => receivedA.push(p));
      clientB.on('seat.locked', (p: Record<string, unknown>) => receivedB.push(p));

      expect(await emitJoin(clientA, showId)).toEqual({ ok: true });
      expect(await emitJoin(clientB, showId)).toEqual({ ok: true });

      const ev = {
        eventId: uuidv7(),
        type: 'booking.held',
        occurredAt: new Date().toISOString(),
        aggregateId: bookingId,
        version: 1,
        payload: {
          bookingId,
          showId,
          userId,
          seats: ['F7', 'F8'],
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
          totalPaise: 64000,
        },
      };
      await publisher.xadd(STREAM_BOOKING, '*', 'event', JSON.stringify(ev));

      await waitFor(() => receivedA.length === 1 && receivedB.length === 1);

      for (const payload of [receivedA[0]!, receivedB[0]!]) {
        expect(Object.keys(payload).sort()).toEqual(['at', 'seats', 'showId']);
        expect(payload.showId).toBe(showId);
        expect(payload.seats).toEqual(['F7', 'F8']);
        expect(payload.userId).toBeUndefined();
        expect(payload.bookingId).toBeUndefined();
      }
    } finally {
      clientA.disconnect();
      clientB.disconnect();
    }
  });

  it('2. computes accurate viewer count across both instances on join and disconnect', async () => {
    const showId = uuidv7();
    const clientA = await connectSocket(port1);
    const clientB = await connectSocket(port2);

    try {
      const countsA: number[] = [];
      const countsB: number[] = [];
      clientA.on('show.viewers', (p: { showId: string; count: number }) => {
        if (p.showId === showId) countsA.push(p.count);
      });
      clientB.on('show.viewers', (p: { showId: string; count: number }) => {
        if (p.showId === showId) countsB.push(p.count);
      });

      await emitJoin(clientA, showId);
      await waitFor(() => countsA.at(-1) === 1);

      await emitJoin(clientB, showId);
      await waitFor(() => countsA.at(-1) === 2 && countsB.at(-1) === 2);

      clientB.disconnect();
      await waitFor(() => countsA.at(-1) === 1);
    } finally {
      clientA.disconnect();
      clientB.disconnect();
    }
  });

  it('3. ignores invalid show:join, refuses 4th room, and enforces per-socket rate limit', async () => {
    const client = await connectSocket(port1);
    try {
      expect(await emitJoin(client, 'not-a-uuid')).toEqual({ ok: false, error: 'INVALID_PAYLOAD' });
      expect(await emitJoin(client, uuidv7())).toEqual({ ok: true });
      expect(await emitJoin(client, uuidv7())).toEqual({ ok: true });
      expect(await emitJoin(client, uuidv7())).toEqual({ ok: true });
      expect(await emitJoin(client, uuidv7())).toEqual({ ok: false, error: 'ROOM_LIMIT' });

      // Trigger rate limit (eventsPerSec is 6 in test setup).
      const replies = await Promise.all(
        Array.from({ length: 10 }, () => emitJoin(client, 'bad-payload')),
      );
      expect(replies.some((r) => r.error === 'RATE_LIMITED')).toBe(true);
    } finally {
      client.disconnect();
    }
  });

  it('4. allows expired JWT to connect as anonymous viewer', async () => {
    const expiredToken = await new SignJWT({ role: 'USER' })
      .setProtectedHeader({ alg: 'ES256', kid: 'test-kid' })
      .setSubject(uuidv7())
      .setIssuer('cinebook-auth')
      .setAudience('cinebook-api')
      .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(privateKey);

    const client = await connectSocket(port1, expiredToken);
    try {
      expect(client.connected).toBe(true);
      const showId = uuidv7();
      expect(await emitJoin(client, showId)).toEqual({ ok: true });

      const serverSocket = rt1.io.sockets.sockets.get(client.id!);
      expect(serverSocket?.data.userId).toBeUndefined();
    } finally {
      client.disconnect();
    }
  });
});
