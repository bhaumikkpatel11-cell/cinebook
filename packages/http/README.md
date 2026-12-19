# @cinebook/http

Shared Express 5 server factory, error handling, validation, internal auth trust, graceful shutdown, and HTTP client helpers.

## Express 5 Note

In Express 5, `req.query` is a read-only getter. The `validate({ query })` middleware stores parsed query parameters on `res.locals.query` instead of overwriting `req.query`.

## API

- `createApp({ service, logger, routes, readiness })` — builds an Express 5 app with Helmet, 100 kb JSON limit, `x-request-id` (UUID v7), `pino-http`, `/health/live`, `/health/ready`, 404, and spec-compliant error handler.
- `AppError` and helpers: `badRequest`, `unauthorized`, `forbidden`, `notFound`, `conflict`, `unprocessable`, `tooManyRequests`, `unavailable`.
- `validate({ body?, query?, params? })` — Zod validation middleware.
- `trustInternal(token)`, `requireAuth()`, `requireRole(role)` — internal identity header trust using constant-time token comparison.
- `startServer(app, { port, logger, onShutdown, shutdownTimeoutMs })` — listens and handles `SIGTERM`/`SIGINT` with a 10 s drain timeout.
- `httpClient({ baseUrl, timeoutMs, internalToken, maxRetries })` — `fetch` wrapper that propagates `x-request-id`, attaches `x-internal-token`, retries idempotent GETs, and maps error responses to `AppError`.
