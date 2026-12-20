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
import { getDistinctTargetLists, matchRoute } from './routes/registry.js';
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

const RETRYABLE_CONNECT_CODES = new Set([
  'ECONNREFUSED',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ECONNRESET',
]);

function isPreRequestConnectError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && RETRYABLE_CONNECT_CODES.has(code);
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
  const parsedGlobalLimit = Number(process.env.GATEWAY_GLOBAL_RATE_LIMIT ?? 300);
  const envGlobalLimit =
    Number.isFinite(parsedGlobalLimit) && parsedGlobalLimit > 0 ? parsedGlobalLimit : 300;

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
    globalRateLimit = { points: envGlobalLimit, windowSec: 60 },
  } = options;

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);

  const originSet = new Set(webOrigins);
  const distinctTargets = getDistinctTargetLists(routes);
  const breakersByUrl = new Map<string, CircuitBreaker>();
  const rrCursor = new Map<string, number>();

  for (const [targetName, urls] of distinctTargets.entries()) {
    rrCursor.set(targetName, 0);
    for (const url of urls) {
      if (!breakersByUrl.has(url)) {
        breakersByUrl.set(url, new CircuitBreaker(circuitBreakerOptions));
      }
    }
  }

  // Create one proxy middleware per (route, upstreamUrl) preserving original body stream (no express.json()).
  const proxiesByRoute = new Map<CompiledRoute, Array<{ url: string; proxy: RequestHandler }>>();
  for (const route of routes) {
    const entries = route.targetUrls.map((targetUrl, entryIdx) => {
      const breaker = breakersByUrl.get(targetUrl)!;
      const proxy = createProxyMiddleware<Request, Response>({
        target: targetUrl,
        changeOrigin: true,
        // proxyTimeout only (do not set `timeout`, which drops client sockets before error handling).
        proxyTimeout: 3_000,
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
          proxyRes(proxyRes, _req, res) {
            const servedBy = proxyRes.headers['x-served-by'];
            if (servedBy !== undefined) {
              res.setHeader('x-served-by', servedBy);
            }
            const status = proxyRes.statusCode ?? 502;
            if (status >= 500) {
              breaker.recordFailure();
            } else {
              breaker.recordSuccess();
            }
          },
          error(err, req, res) {
            breaker.recordFailure();
            if (!('writeHead' in res) || typeof res.writeHead !== 'function') {
              res.destroy();
              return;
            }
            const exprRes = res as Response;
            const exprReq = req as Request;
            const locals = exprRes.locals as Record<string, unknown>;
            const requestId = typeof locals?.requestId === 'string' ? locals.requestId : 'unknown';

            // Retry once on the next healthy upstream when the first upstream failed before receiving bytes.
            const alreadyRetried = Boolean(locals?.retriedOnce);
            const routeCandidates = proxiesByRoute.get(route) ?? [];
            if (
              !exprRes.headersSent &&
              !alreadyRetried &&
              routeCandidates.length > 1 &&
              isPreRequestConnectError(err)
            ) {
              for (let offset = 1; offset < routeCandidates.length; offset++) {
                const nextIdx = (entryIdx + offset) % routeCandidates.length;
                const fallback = routeCandidates[nextIdx]!;
                const nextBreaker = breakersByUrl.get(fallback.url)!;
                if (nextBreaker.canRequest()) {
                  locals.retriedOnce = true;
                  locals.matchedUpstream = fallback.url;
                  rrCursor.set(route.target, (nextIdx + 1) % routeCandidates.length);
                  logger.warn(
                    {
                      err,
                      target: route.target,
                      failedUpstream: targetUrl,
                      retryUpstream: fallback.url,
                      requestId,
                    },
                    'Retrying request on next healthy upstream after connect error',
                  );
                  fallback.proxy(exprReq, exprRes, () => {
                    sendError(
                      exprRes,
                      502,
                      'BAD_GATEWAY',
                      `Upstream service "${targetDisplayName(route.target)}" failed`,
                      requestId,
                    );
                  });
                  return;
                }
              }
            }

            logger.error(
              { err, target: route.target, upstream: targetUrl, requestId },
              'Upstream proxy error',
            );
            if (isTimeoutError(err)) {
              sendError(exprRes, 504, 'UPSTREAM_TIMEOUT', 'Upstream service timed out', requestId);
              return;
            }
            if (isPreRequestConnectError(err)) {
              sendError(
                exprRes,
                503,
                'SERVICE_UNAVAILABLE',
                `Upstream service "${targetDisplayName(route.target)}" is unavailable`,
                requestId,
              );
              return;
            }
            sendError(
              exprRes,
              502,
              'BAD_GATEWAY',
              `Upstream service "${targetDisplayName(route.target)}" returned an invalid response`,
              requestId,
            );
          },
        },
      });
      return { url: targetUrl, proxy };
    });
    proxiesByRoute.set(route, entries);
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
      Array.from(distinctTargets.entries()).map(async ([targetEnv, baseUrls]) => {
        const name = targetDisplayName(targetEnv);
        const start = performance.now();
        const replicaResults = await Promise.all(
          baseUrls.map(async (baseUrl) => {
            const rStart = performance.now();
            try {
              const response = await fetch(`${baseUrl}/health/ready`, {
                method: 'GET',
                signal: AbortSignal.timeout(2000),
              });
              return {
                url: baseUrl,
                status: response.ok ? ('ok' as const) : ('fail' as const),
                latencyMs: Math.round(performance.now() - rStart),
              };
            } catch {
              return {
                url: baseUrl,
                status: 'fail' as const,
                latencyMs: Math.round(performance.now() - rStart),
              };
            }
          }),
        );
        const latencyMs = Math.round(performance.now() - start);
        const anyOk = replicaResults.some((r) => r.status === 'ok');
        return [
          name,
          baseUrls.length > 1
            ? { status: anyOk ? 'ok' : 'fail', latencyMs, replicas: replicaResults }
            : { status: anyOk ? 'ok' : 'fail', latencyMs },
        ] as const;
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

    // 7. Round-robin upstream selection skipping open per-upstream circuit breakers.
    const candidates = proxiesByRoute.get(route)!;
    const startIdx = rrCursor.get(route.target) ?? 0;

    let chosen: { url: string; proxy: RequestHandler } | null = null;
    let chosenIdx = startIdx;
    for (let offset = 0; offset < candidates.length; offset++) {
      const idx = (startIdx + offset) % candidates.length;
      const candidate = candidates[idx]!;
      const breaker = breakersByUrl.get(candidate.url)!;
      if (breaker.canRequest()) {
        chosen = candidate;
        chosenIdx = idx;
        break;
      }
    }
    rrCursor.set(route.target, (chosenIdx + 1) % candidates.length);

    if (!chosen) {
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
    res.locals.matchedUpstream = chosen.url;
    chosen.proxy(req, res, next);
  });

  return app;
}
