import { createServer, type Server as HttpServer } from 'node:http';
import { STREAM_BOOKING } from '@cinebook/contracts/events';
import { createConsumer, type StreamConsumer } from '@cinebook/events';
import { createApp } from '@cinebook/http';
import type { Logger } from '@cinebook/logger';
import { checkRedis, type RedisClient } from '@cinebook/redis';
import { createAdapter } from '@socket.io/redis-adapter';
import type { Express } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import { z } from 'zod';

const ShowRoomPayload = z.object({
  showId: z.string().uuid(),
});

const MAX_ROOMS_PER_SOCKET = 3;
const MAX_PAYLOAD_BYTES = 16 * 1024;

export interface SeatBroadcastPayload {
  showId: string;
  seats: string[];
  at: string;
}

export interface CreateRealtimeOptions {
  instanceId: string;
  logger: Logger;
  redis: RedisClient;
  authJwksUrl: string;
  jwtIssuer: string;
  jwtAudience: string;
  webOrigins?: string[];
  maxConnections?: number;
  eventsPerSec?: number;
  viewerThrottleMs?: number;
  consumerGroup?: string;
  consumerBlockMs?: number;
  startConsumer?: boolean;
}

export interface RealtimeRuntime {
  app: Express;
  httpServer: HttpServer;
  io: SocketIOServer;
  start(): Promise<void>;
  close(): Promise<void>;
  isConsumerRunning(): boolean;
  emitViewersNow(showId: string): Promise<void>;
}

function roomName(showId: string): string {
  return `show:${showId}`;
}

export function createRealtimeRuntime(options: CreateRealtimeOptions): RealtimeRuntime {
  const {
    instanceId,
    logger,
    redis,
    authJwksUrl,
    jwtIssuer,
    jwtAudience,
    webOrigins,
    maxConnections = 2000,
    eventsPerSec = 20,
    viewerThrottleMs = 1000,
    consumerGroup = 'realtime',
    consumerBlockMs = 2000,
    startConsumer = true,
  } = options;

  let consumerRunning = false;
  let consumer: StreamConsumer | null = null;
  let pubClient: RedisClient | null = null;
  let subClient: RedisClient | null = null;

  const jwks = createRemoteJWKSet(new URL(authJwksUrl), {
    timeoutDuration: 3000,
    cooldownDuration: 1000,
  });

  async function verifyOptionalToken(token: unknown): Promise<string | undefined> {
    if (typeof token !== 'string' || !token.trim()) return undefined;
    try {
      const { payload } = await jwtVerify(token.trim(), jwks, {
        issuer: jwtIssuer,
        audience: jwtAudience,
        algorithms: ['ES256'],
      });
      return typeof payload.sub === 'string' && payload.sub ? payload.sub : undefined;
    } catch {
      // Optional auth: invalid/expired tokens still connect as anonymous viewers.
      return undefined;
    }
  }

  const app = createApp({
    service: 'realtime-service',
    logger,
    readiness: async () => {
      const cache = await checkRedis(redis);
      const stream = startConsumer ? (consumerRunning ? 'ok' : 'fail') : 'ok';
      return { redis: cache, consumer: stream };
    },
    routes(router) {
      router.get('/health/instance', (_req, res) => {
        res.status(200).json({ instanceId, connections: io.engine.clientsCount });
      });
    },
  });

  const httpServer = createServer(app);
  const io = new SocketIOServer(httpServer, {
    path: '/socket.io',
    transports: ['websocket'],
    maxHttpBufferSize: MAX_PAYLOAD_BYTES,
    cors:
      webOrigins && webOrigins.length > 0
        ? { origin: webOrigins, credentials: true }
        : { origin: true, credentials: true },
  });

  // Per-room trailing-throttle viewer broadcasts.
  const viewerLastEmit = new Map<string, number>();
  const viewerTimers = new Map<string, NodeJS.Timeout>();

  async function emitViewersNow(showId: string): Promise<void> {
    const room = roomName(showId);
    viewerLastEmit.set(room, Date.now());
    try {
      const sockets = await io.in(room).fetchSockets();
      const count = sockets.length;
      io.to(room).emit('show.viewers', { showId, count });
    } catch (err) {
      logger.warn({ err, showId, instanceId }, 'Failed to fetch room viewer count');
    }
  }

  function scheduleViewerBroadcast(showId: string): void {
    const room = roomName(showId);
    const now = Date.now();
    const last = viewerLastEmit.get(room) ?? 0;
    const elapsed = now - last;

    if (elapsed >= viewerThrottleMs) {
      const existing = viewerTimers.get(room);
      if (existing) {
        clearTimeout(existing);
        viewerTimers.delete(room);
      }
      void emitViewersNow(showId);
      return;
    }

    if (viewerTimers.has(room)) return;
    const delay = Math.max(20, viewerThrottleMs - elapsed);
    const timer = setTimeout(() => {
      viewerTimers.delete(room);
      void emitViewersNow(showId);
    }, delay);
    timer.unref();
    viewerTimers.set(room, timer);
  }

  // Connection limit + optional JWT auth middleware.
  io.use((socket, next) => {
    if (io.engine.clientsCount >= maxConnections) {
      logger.warn(
        { instanceId, count: io.engine.clientsCount, maxConnections },
        'Rejecting socket connection: maxConnections reached',
      );
      next(new Error('SERVER_BUSY'));
      return;
    }

    const rawAuth = socket.handshake.auth as { token?: unknown } | undefined;
    void verifyOptionalToken(rawAuth?.token).then((userId) => {
      socket.data.userId = userId;
      socket.data.rooms = new Set<string>();
      next();
    });
  });

  function createSocketRateLimiter() {
    let windowStart = Date.now();
    let count = 0;
    return () => {
      const now = Date.now();
      if (now - windowStart >= 1000) {
        windowStart = now;
        count = 0;
      }
      count += 1;
      return count <= eventsPerSec;
    };
  }

  io.on('connection', (socket: Socket) => {
    const allowEvent = createSocketRateLimiter();
    const joinedShows = socket.data.rooms as Set<string>;
    const requestId = socket.handshake.headers['x-request-id'];
    logger.info(
      {
        instanceId,
        socketId: socket.id,
        userId: socket.data.userId as string | undefined,
        requestId: typeof requestId === 'string' ? requestId : undefined,
      },
      'Realtime client connected',
    );

    socket.on(
      'show:join',
      async (raw: unknown, ack?: (resp: { ok: boolean; error?: string }) => void) => {
        if (!allowEvent()) {
          logger.warn({ instanceId, socketId: socket.id }, 'Socket event rate limit exceeded');
          ack?.({ ok: false, error: 'RATE_LIMITED' });
          return;
        }

        const parsed = ShowRoomPayload.safeParse(raw);
        if (!parsed.success) {
          logger.warn(
            { instanceId, socketId: socket.id, reason: parsed.error.message },
            'Ignoring invalid show:join payload',
          );
          ack?.({ ok: false, error: 'INVALID_PAYLOAD' });
          return;
        }

        const { showId } = parsed.data;
        if (!joinedShows.has(showId) && joinedShows.size >= MAX_ROOMS_PER_SOCKET) {
          logger.warn(
            { instanceId, socketId: socket.id, showId, maxRooms: MAX_ROOMS_PER_SOCKET },
            'Refusing show:join: max rooms per socket reached',
          );
          ack?.({ ok: false, error: 'ROOM_LIMIT' });
          return;
        }

        await socket.join(roomName(showId));
        joinedShows.add(showId);
        logger.info(
          { instanceId, socketId: socket.id, showId, roomSizeLocal: joinedShows.size },
          'Socket joined show room',
        );
        scheduleViewerBroadcast(showId);
        ack?.({ ok: true });
      },
    );

    socket.on('show:leave', async (raw: unknown) => {
      if (!allowEvent()) {
        logger.warn({ instanceId, socketId: socket.id }, 'Socket event rate limit exceeded');
        return;
      }

      const parsed = ShowRoomPayload.safeParse(raw);
      if (!parsed.success) {
        logger.warn(
          { instanceId, socketId: socket.id, reason: parsed.error.message },
          'Ignoring invalid show:leave payload',
        );
        return;
      }

      const { showId } = parsed.data;
      await socket.leave(roomName(showId));
      joinedShows.delete(showId);
      scheduleViewerBroadcast(showId);
    });

    socket.on('disconnect', (reason) => {
      logger.info(
        {
          instanceId,
          socketId: socket.id,
          reason,
          roomsCount: joinedShows.size,
        },
        'Realtime client disconnected',
      );
      const affected = Array.from(joinedShows);
      joinedShows.clear();
      for (const showId of affected) {
        scheduleViewerBroadcast(showId);
      }
    });
  });

  function broadcastSeatEvent(
    eventName: 'seat.locked' | 'seat.released' | 'seat.booked',
    payload: SeatBroadcastPayload,
  ): void {
    // Strictly never include userId or bookingId in public room broadcasts.
    io.to(roomName(payload.showId)).emit(eventName, {
      showId: payload.showId,
      seats: payload.seats,
      at: payload.at,
    });
  }

  return {
    app,
    httpServer,
    io,
    isConsumerRunning: () => consumerRunning,
    emitViewersNow,

    async start() {
      // Two dedicated ioredis clients required by @socket.io/redis-adapter.
      pubClient = redis.duplicate({ enableOfflineQueue: true });
      subClient = redis.duplicate({ enableOfflineQueue: true });
      await Promise.all([pubClient.ping(), subClient.ping()]);
      io.adapter(createAdapter(pubClient, subClient));

      if (startConsumer) {
        consumer = createConsumer({
          redis,
          stream: STREAM_BOOKING,
          group: consumerGroup,
          consumer: instanceId,
          logger,
          blockMs: consumerBlockMs,
          handlers: {
            'booking.held': async (event) => {
              broadcastSeatEvent('seat.locked', {
                showId: event.payload.showId,
                seats: event.payload.seats,
                at: event.occurredAt,
              });
            },
            'booking.released': async (event) => {
              broadcastSeatEvent('seat.released', {
                showId: event.payload.showId,
                seats: event.payload.seats,
                at: event.occurredAt,
              });
            },
            'booking.expired': async (event) => {
              broadcastSeatEvent('seat.released', {
                showId: event.payload.showId,
                seats: event.payload.seats,
                at: event.occurredAt,
              });
            },
            'booking.failed': async (event) => {
              broadcastSeatEvent('seat.released', {
                showId: event.payload.showId,
                seats: event.payload.seats,
                at: event.occurredAt,
              });
            },
            'booking.cancelled': async (event) => {
              broadcastSeatEvent('seat.released', {
                showId: event.payload.showId,
                seats: event.payload.seats,
                at: event.occurredAt,
              });
            },
            'booking.confirmed': async (event) => {
              broadcastSeatEvent('seat.booked', {
                showId: event.payload.showId,
                seats: event.payload.seats,
                at: event.occurredAt,
              });
            },
          },
        });
        await consumer.start();
        consumerRunning = true;
      }
    },

    async close() {
      for (const timer of viewerTimers.values()) {
        clearTimeout(timer);
      }
      viewerTimers.clear();

      if (consumer) {
        consumerRunning = false;
        await consumer.stop();
        consumer = null;
      }

      // Hint connected clients to reconnect promptly to a surviving instance.
      io.emit('server:shutdown', { reconnect: true });
      await new Promise<void>((resolve) => {
        io.close(() => resolve());
      });

      if (subClient) {
        await subClient.quit().catch(() => undefined);
        subClient = null;
      }
      if (pubClient) {
        await pubClient.quit().catch(() => undefined);
        pubClient = null;
      }
    },
  };
}
