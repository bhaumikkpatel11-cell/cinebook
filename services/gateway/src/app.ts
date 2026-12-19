import type { ServerResponse } from 'node:http';
import { withRequestContext, type Logger } from '@cinebook/logger';
import { checkRedis, type RedisClient } from '@cinebook/redis';
import cors from 'cors';
import express, {
  type Express,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import helmet from 'helmet';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { uuidv7 } from 'uuidv7';
import { CircuitBreaker, type CircuitBreakerOptions } from './middleware/circuit-breaker.js';
import type { JwtVerifier, VerifiedIdentity } from './middleware/jwt.js';
import type { RateLimiter, RateLimitResult } from './middleware/rate-limit.js';
import { stripIdentityHeaders } from './middleware/strip-headers.js';
import { getDistinctTargets, matchRoute } from './routes/registry.js';
import type { CompiledRoute } from './routes/types.js';

export interface CreateGatewayAppOptions {
  logger: Logger;
  redis: RedisClient;
  routes: CompiledRoute[];
  internalToken: string;
  jwtVerifier: JwtVerifier;
  rateLimiter: RateLimiter;
  webOrigins: string[];
  trustProxy: number;
  circuitBreakerOptions?: CircuitBreakerOptions;
  globalRateLimit?: { points: number; windowSec: number };
}

function sendError(
  res: Response | ServerResponse,
  status: number,
  code: string,
  message: string,
  requestId: string,
): void {
  if (res.headersSent) return;
  const payload = JSON.stringify({ error: { code, message, requestId } });
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'x-request-id': requestId,
  });
  res.end(payload);
}

function resolveRequestId(req: Request): string {
  const incoming = req.header('x-request-id');
  if (incoming && incoming.trim().length > 0 && incoming.length <= 128) {
    return incoming.trim();
  }
  return uuidv7();
}

function applyRateLimitHeaders(res: Response, result: RateLimitResult): void {
  res.setHeader('RateLimit-Limit', String(result.limit));
  res.setHeader('RateLimit-Remaining', String(result.remaining));
  res.setHeader('RateLimit-Reset', String(result.resetUnixSec));
  if (!result.allowed) {
    res.setHeader('Retry-After', String(result.retryAfterSec));
  }
}

function targetDisplayName(envVarName: string): string {
  return envVarName
    .replace(/^SERVICE_/, '')
    .replace(/_URL$/, '')
    .toLowerCase();
}

function isTimeoutError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const code = (err as { code?: unknown }).code;
  const message = (err as { message?: unknown }).message;
  return (
    code === 'ETIMEDOUT' ||
    code === 'ESOCKETTIMEDOUT' ||
    (typeof message === 'string' && message.toLowerCase().includes('timeout'))
  );
}

export function createGatewayApp(options: CreateGatewayAppOptions): Express {
  const {
    logger,
    redis,
    routes,
    internalToken,
    jwtVerifier,
    rateLimiter,
    webOrigins,
    trustProxy,
    circuitBreakerOptions,
    globalRateLimit = { points: 300, windowSec: 60 },
  } = options;

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);

  const originSet = new Set(webOrigins);
  const distinctTargets = getDistinctTargets(routes);
  const breakers = new Map<string, CircuitBreaker>();

  for (const targetName of distinctTargets.keys()) {
    breakers.set(targetName, new CircuitBreaker(circuitBreakerOptions));
  }

  // Create one proxy middleware per route (preserving original body stream — no express.json()).
  const proxyByRoute = new Map<CompiledRoute, RequestHandler>();
  for (const route of routes) {
    const breaker = breakers.get(route.target)!;
    const proxy = createProxyMiddleware<Request, Response>({
      target: route.targetUrl,
      changeOrigin: true,
      proxyTimeout: 10_000,
      timeout: 10_000,
      pathRewrite: route.rewrite
        ? (reqPath: string) => {
            const [from, to] = route.rewrite!;
            if (
              reqPath === from ||
              reqPath.startsWith(`${from}/`) ||
              reqPath.startsWith(`${from}?`)
            ) {
              return `${to}${reqPath.slice(from.length)}`;
            }
            return reqPath;
          }
        : undefined,
      on: {
        proxyReq(proxyReq, req, res) {
          const requestId = (res.locals.requestId as string | undefined) ?? 'unknown';
          const identity = res.locals.identity as VerifiedIdentity | undefined;

          proxyReq.setHeader('x-internal-token', internalToken);
          proxyReq.setHeader('x-request-id', requestId);
          if (identity) {
            proxyReq.setHeader('x-user-id', identity.userId);
            proxyReq.setHeader('x-user-role', identity.role);
          } else {
            proxyReq.removeHeader('x-user-id');
            proxyReq.removeHeader('x-user-role');
          }
          // Ensure client cookies are preserved upstream.
          if (req.headers.cookie) {
            proxyReq.setHeader('cookie', req.headers.cookie);
          }
        },
        proxyRes(proxyRes) {
          const status = proxyRes.statusCode ?? 502;
          if (status >= 500) {
            breaker.recordFailure();
          } else {
            breaker.recordSuccess();
          }
        },
        error(err, _req, res) {
          breaker.recordFailure();
          if (!('writeHead' in res) || typeof res.writeHead !== 'function') {
            res.destroy();
            return;
          }
          const locals = 'locals' in res ? (res.locals as Record<string, unknown>) : undefined;
          const requestId = typeof locals?.requestId === 'string' ? locals.requestId : 'unknown';

          logger.error({ err, target: route.target, requestId }, 'Upstream proxy error');
          if (isTimeoutError(err)) {
            sendError(res, 504, 'UPSTREAM_TIMEOUT', 'Upstream service timed out', requestId);
            return;
          }
          sendError(
            res,
            503,
            'SERVICE_UNAVAILABLE',
            `Upstream service "${targetDisplayName(route.target)}" is unavailable`,
            requestId,
          );
        },
      },
    });
    proxyByRoute.set(route, proxy);
  }

  // 1. Request ID + AsyncLocalStorage context + access log.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = resolveRequestId(req);
    const startNs = process.hrtime.bigint();
    res.locals.requestId = requestId;
    res.setHeader('x-request-id', requestId);

    withRequestContext({ requestId }, () => {
      res.on('finish', () => {
        if (req.path === '/health/live') return;
        const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
        const identity = res.locals.identity as VerifiedIdentity | undefined;
        logger.info(
          {
            method: req.method,
            route: (res.locals.matchedRoute as string | undefined) ?? req.path,
            target: res.locals.matchedTarget as string | undefined,
            status: res.statusCode,
            durationMs: Math.round(durationMs * 100) / 100,
            userId: identity?.userId,
          },
          'gateway request completed',
        );
      });
      next();
    });
  });

  app.use(helmet());

  // 2. CORS allow-list.
  app.use(
    cors({
      origin(origin, callback) {
        // Allow non-browser requests with no Origin header (curl, service-to-service).
        if (!origin) {
          callback(null, true);
          return;
        }
        callback(null, originSet.has(origin));
      },
      credentials: true,
    }),
  );

  // 3. Strip spoofable identity headers from every incoming request.
  app.use(stripIdentityHeaders);

  // Health endpoints.
  app.get('/health/live', (_req: Request, res: Response) => {
    res.status(200).json({ status: 'ok', service: 'gateway' });
  });

  app.get('/health/ready', async (_req: Request, res: Response) => {
    const [redisStatus, jwksStatus] = await Promise.all([
      checkRedis(redis),
      jwtVerifier.checkJwksReachable(),
    ]);
    const checks = { redis: redisStatus, jwks: jwksStatus };
    const allOk = redisStatus === 'ok' && jwksStatus === 'ok';
    res.status(allOk ? 200 : 503).json({
      status: allOk ? 'ok' : 'fail',
      service: 'gateway',
      checks,
    });
  });

  // Admin health fan-out endpoint.
  app.get('/api/admin/health', async (req: Request, res: Response) => {
    const requestId = (res.locals.requestId as string | undefined) ?? 'unknown';
    res.locals.matchedRoute = '/api/admin/health';
    res.locals.matchedTarget = 'gateway';

    const identity = await jwtVerifier.verifyBearer(req.header('authorization'));
    if (!identity) {
      sendError(res, 401, 'UNAUTHORIZED', 'Authentication required', requestId);
      return;
    }
    res.locals.identity = identity;
    if (identity.role !== 'ADMIN') {
      sendError(res, 403, 'FORBIDDEN', 'Admin role is required', requestId);
      return;
    }

    const clientIp = req.ip ?? 'unknown';
    const globalResult = await rateLimiter.consume(
      `rl:global:ip:${clientIp}`,
      globalRateLimit.points,
      globalRateLimit.windowSec,
    );
    applyRateLimitHeaders(res, globalResult);
    if (!globalResult.allowed) {
      sendError(res, 429, 'RATE_LIMITED', 'Too many requests', requestId);
      return;
    }

    const entries = await Promise.all(
      Array.from(distinctTargets.entries()).map(async ([targetEnv, baseUrl]) => {
        const name = targetDisplayName(targetEnv);
        const start = performance.now();
        try {
          const response = await fetch(`${baseUrl}/health/ready`, {
            method: 'GET',
            signal: AbortSignal.timeout(2000),
          });
          const latencyMs = Math.round(performance.now() - start);
          return [name, { status: response.ok ? 'ok' : 'fail', latencyMs }] as const;
        } catch {
          const latencyMs = Math.round(performance.now() - start);
          return [name, { status: 'fail', latencyMs }] as const;
        }
      }),
    );

    res.status(200).json(Object.fromEntries(entries));
  });

  // 4-8. Dynamic route registry pipeline.
  app.use(async (req: Request, res: Response, next: NextFunction) => {
    const requestId = (res.locals.requestId as string | undefined) ?? 'unknown';
    const route = matchRoute(routes, req.method, req.path);

    if (!route) {
      sendError(res, 404, 'NOT_FOUND', `Route ${req.method} ${req.path} not found`, requestId);
      return;
    }

    res.locals.matchedRoute = route.path;
    res.locals.matchedTarget = targetDisplayName(route.target);

    // 5. Auth check.
    let identity: VerifiedIdentity | null = null;
    if (route.auth !== 'public') {
      identity = await jwtVerifier.verifyBearer(req.header('authorization'));
      if (route.auth === 'user' || route.auth === 'admin') {
        if (!identity) {
          sendError(res, 401, 'UNAUTHORIZED', 'Authentication required', requestId);
          return;
        }
        if (route.auth === 'admin' && identity.role !== 'ADMIN') {
          sendError(res, 403, 'FORBIDDEN', 'Admin role is required', requestId);
          return;
        }
      }
      if (identity) {
        res.locals.identity = identity;
      }
    }

    // 6. Rate limiting (global + optional route-specific).
    const clientIp = req.ip ?? 'unknown';
    const globalResult = await rateLimiter.consume(
      `rl:global:ip:${clientIp}`,
      globalRateLimit.points,
      globalRateLimit.windowSec,
    );
    applyRateLimitHeaders(res, globalResult);
    if (!globalResult.allowed) {
      sendError(res, 429, 'RATE_LIMITED', 'Too many requests', requestId);
      return;
    }

    if (route.rateLimit) {
      const subject =
        route.rateLimit.by === 'user' && identity?.userId
          ? `user:${identity.userId}`
          : `ip:${clientIp}`;
      const routeKey = `rl:route:${route.method}:${route.path}:${subject}`;
      const routeResult = await rateLimiter.consume(
        routeKey,
        route.rateLimit.points,
        route.rateLimit.windowSec,
      );
      applyRateLimitHeaders(res, routeResult);
      if (!routeResult.allowed) {
        sendError(res, 429, 'RATE_LIMITED', 'Too many requests', requestId);
        return;
      }
    }

    // 7. Circuit breaker check per target.
    const breaker = breakers.get(route.target)!;
    if (!breaker.canRequest()) {
      sendError(
        res,
        503,
        'SERVICE_UNAVAILABLE',
        `Upstream service "${targetDisplayName(route.target)}" is temporarily unavailable`,
        requestId,
      );
      return;
    }

    // 8. Proxy request upstream.
    const proxy = proxyByRoute.get(route)!;
    proxy(req, res, next);
  });

  return app;
}
