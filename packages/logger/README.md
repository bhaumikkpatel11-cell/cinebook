# @cinebook/logger

Pino logger factory and AsyncLocalStorage request context.

## API

- `createLogger({ service, level?, destination? })` — creates a JSON Pino logger (`pino-pretty` when `NODE_ENV=development` and available). Automatically attaches `service`, `requestId`, and `userId` (when present) and redacts authorization headers, cookies, passwords, and tokens.
- `requestContext` — `AsyncLocalStorage<RequestContext>` storing `{ requestId, userId? }`.
- `getRequestId()` — returns the current request ID or `undefined`.
- `withRequestContext(ctx, fn)` — runs `fn` inside a request context.
- `updateRequestContext(partial)` — mutates the active request context (e.g. to attach `userId` after auth).
