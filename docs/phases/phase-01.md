# Phase 01 — Foundation

> Read `docs/spec/00-project-spec.md` fully before starting. Follow its
> conventions and THE OWNERSHIP RULE (section 4).

## Goal
Create the monorepo skeleton and the shared packages every later phase builds
on, plus a local Postgres + Redis setup and CI. **No business features in this
phase.** At the end, `pnpm install && pnpm check` passes, and `./scripts/dev.sh up`
starts healthy Postgres and Redis with all five service databases created.

## Files this phase OWNS (create only these)
```
/package.json
/pnpm-workspace.yaml
/turbo.json
/tsconfig.base.json
/eslint.config.js
/.prettierrc.json
/.prettierignore
/.editorconfig
/.gitignore
/.nvmrc
/.npmrc
/.env.example
/pnpm-lock.yaml                 (generated; later phases may update it through pnpm only)
/vitest.workspace.ts            (only if you need it; prefer per-package configs)
/.github/workflows/ci.yml
/scripts/dev.sh
/scripts/wait-for-healthy.sh
/infra/compose/00-base.yml
/infra/postgres/init/01-create-databases.sh
/packages/config/**
/packages/logger/**
/packages/http/**
/packages/db/**
/packages/redis/**
/packages/contracts/**          (only src/common.ts + package setup in this phase)
/packages/testing/**
/docs/dev-setup.md
/reports/phase-01-report.md
```
Do **not** create `services/`, `apps/`, `README.md`, or anything else.
Later phases own those. (`README.md` belongs to Phase 10.)

`docs/spec/`, `docs/phases/` and `docs/design/` are already present and owned by the
human. Never edit them.

---

## Tasks

### 1. Root workspace
- `package.json`: `"private": true`, `"type": "module"`, `"packageManager": "pnpm@9.x"`
  (pin the exact version you install), `"engines": { "node": ">=24" }`.
  Scripts (all through Turborepo so later packages join automatically):
  `build`, `dev`, `lint`, `typecheck`, `test`, `test:integration`, `format`,
  `format:check`, and `check` = `lint && typecheck && test`.
- `pnpm-workspace.yaml`: `apps/*`, `services/*`, `packages/*`.
- `turbo.json`: tasks `build` (dependsOn `^build`, outputs `dist/**`), `lint`,
  `typecheck` (dependsOn `^build`), `test`, `test:integration` (no cache), `dev`
  (persistent, no cache).
- `tsconfig.base.json`: `strict`, `target: ES2023`, `module/moduleResolution: NodeNext`,
  `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes: false`, `declaration`,
  `sourceMap`, `skipLibCheck`, `verbatimModuleSyntax`.
- `eslint.config.js`: flat config with `typescript-eslint` (recommended-type-checked
  is optional; recommended is enough), `eslint-config-prettier`. Ignore `dist/`, `coverage/`.
- `.nvmrc` = `24`. `.npmrc`: `auto-install-peers=true`.
- `.gitignore`: node_modules, dist, coverage, .env, .env.*, !.env.example, *.log,
  .turbo, playwright-report, load-tests/results/*.json (keep the folder with `.gitkeep`
  if you create it; do not create the load-tests folder in this phase).
- Root `.env.example`: only the shared local values
  (`POSTGRES_USER`, `POSTGRES_PASSWORD`, `REDIS_URL`, `INTERNAL_TOKEN`, `NODE_ENV`).

### 2. Shared package rules (apply to every `packages/*`)
- Name `@cinebook/<name>`, `"type": "module"`, built with `tsc` to `dist/`.
- `exports` map points to `dist` with types (`"types"` + `"import"`).
- Each package has `package.json`, `tsconfig.json` (extends base), `src/`,
  `vitest.config.ts`, unit tests `src/**/*.test.ts`, and a short `README.md`
  describing its API.
- Scripts: `build`, `lint`, `typecheck`, `test`, and `test:integration` where relevant.

### 3. `@cinebook/config`
- `loadConfig(schema: ZodObject, env = process.env)` → typed, frozen config.
  On failure it throws one error listing **every** invalid or missing key (do not print values).
- Export reusable Zod pieces: `port`, `postgresUrl`, `redisUrl`, `logLevel`, `nodeEnv`,
  `secret(minLength)`.
- Tests: valid env, missing keys listed together, defaults applied, secrets not leaked in the error message.

### 4. `@cinebook/logger`
- `createLogger({ service, level })` → Pino logger, JSON output in production,
  pretty output only when `NODE_ENV=development` (`pino-pretty` as a dev dependency).
- Redact paths: `req.headers.authorization`, `req.headers.cookie`, `*.password`,
  `*.token`, `*.refreshToken`.
- `requestContext`: AsyncLocalStorage storing `{ requestId, userId? }`, plus
  `getRequestId()` and `withRequestContext(ctx, fn)`.
- Tests: redaction works; context survives across `await`.

### 5. `@cinebook/http`
- `createApp({ service, logger, routes: (app) => void, readiness: () => Promise<Record<string,'ok'|'fail'>> })`:
  Express 5 app with `helmet`, `express.json({ limit: '100kb' })`, request-id middleware
  (reads `x-request-id` or creates a UUID v7, sets the response header, stores it in the logger context),
  `pino-http` access logs, `GET /health/live` (always 200) and `GET /health/ready`
  (200 when every check is `ok`, else 503 with the check map), 404 handler, and the error handler.
- `AppError(status, code, message, details?)` and helpers: `badRequest`, `unauthorized`,
  `forbidden`, `notFound`, `conflict`, `unprocessable`, `tooManyRequests`, `unavailable`.
- Error handler: turns `AppError` and `ZodError` (→ 400 `VALIDATION_FAILED` with field
  issues) into the spec's error shape; unknown errors → 500 `INTERNAL` without leaking
  the stack in production.
- `validate({ body?, query?, params? })` middleware using Zod; parsed values replace
  `req.body` and so on (on Express 5 `req.query` is a getter; store parsed query on
  `res.locals.query` and document that).
- `trustInternal(token)` middleware: when `x-internal-token` matches, it puts
  `{ userId, role }` from `x-user-id` and `x-user-role` on `res.locals.auth`; otherwise it
  ignores those headers. Plus `requireAuth()` and `requireRole('ADMIN')` built on it.
- `startServer(app, { port, logger, onShutdown: Array<() => Promise<void>> })`:
  listens, handles SIGTERM and SIGINT, stops accepting connections, waits for in-flight
  requests (max 10 s), runs the shutdown hooks in order, exits 0.
- `httpClient({ baseUrl, timeoutMs = 3000, internalToken })`: small `fetch` wrapper that
  forwards `x-request-id` from context, sets the internal token, applies the timeout with
  `AbortSignal.timeout`, retries idempotent GETs up to 3 times with backoff + jitter, and
  turns error responses into `AppError`.
- Tests (Supertest): health endpoints, readiness 503, Zod → 400 shape, AppError shape,
  request-id echoed or created, 404 shape, internal-trust header ignored when the token is wrong.

### 6. `@cinebook/db`
- `createPool({ connectionString, max, statementTimeoutMs = 5000, lockTimeoutMs = 3000, applicationName })`:
  `pg.Pool` that sets `statement_timeout`, `lock_timeout` and `idle_in_transaction_session_timeout` on connect.
- `withTransaction(pool, fn, { isolation?: 'read committed' | 'repeatable read' | 'serializable', retries = 3 })`:
  BEGIN / COMMIT / ROLLBACK, always releases the client, retries the whole function on
  SQLSTATE `40P01` and `40001` with exponential backoff + jitter, rethrows anything else.
- `isUniqueViolation(err, constraint?)`, `isDeadlock(err)`, `isSerializationFailure(err)`.
- `runMigrations({ databaseUrl, dir })` wrapping `node-pg-migrate`'s programmatic API (up).
- `checkDb(pool)` for readiness (`SELECT 1`).
- Unit tests for the error helpers; **integration tests with Testcontainers** (Postgres 17):
  commit, rollback on throw, retry-then-succeed on an injected deadlock (simulate by
  throwing an error with code `40P01` on the first attempt), and a real deadlock between
  two transactions that lock two rows in opposite order — assert one retries and both
  finally succeed.

### 7. `@cinebook/redis`
- `createRedis(url, { name })` → `ioredis` client with sensible retry strategy, lazy
  connect off, error logging; `checkRedis(client)` for readiness (`PING`).
- `defineScript(client, name, lua, numKeys)` helper that registers a Lua script with
  `defineCommand` and returns a typed function.
- Integration test with Testcontainers (Redis 7.4): ping, and one sample Lua script
  (an atomic compare-and-delete: delete a key only if its value equals ARGV[1]).

### 8. `@cinebook/contracts`
- `package.json` uses subpath exports: `"./*": { "types": "./dist/*.d.ts", "import": "./dist/*.js" }`.
- Only `src/common.ts` in this phase: Zod `ErrorResponse` schema, `uuid` schema,
  `isoDateTime`, `paise` (non-negative int), `cursorPage<T>()` helper, `Role` enum
  (`USER`, `ADMIN`).
- Document in its README that later phases add `src/<domain>.ts` files.

### 9. `@cinebook/testing`
- `startPostgres()` → starts a Testcontainers `postgres:17-alpine`, returns
  `{ url, stop }`; `startRedis()` → `redis:7.4-alpine`, returns `{ url, stop }`.
- `createTestDb(url, migrationsDir)` → creates a fresh database with a random name,
  runs migrations, and returns `{ pool, drop }`.
- Used by the db/redis integration tests in this phase.

### 10. Local infrastructure
- `infra/compose/00-base.yml`, with project name `cinebook`:
  - `postgres:17-alpine` with a named volume, healthcheck `pg_isready`, port 5432,
    env from root `.env`, init script mounted at `/docker-entrypoint-initdb.d`.
    Server settings via `command`: `max_connections=200`, `shared_buffers=256MB`.
  - `redis:7.4-alpine` with `--appendonly yes`, named volume, healthcheck `redis-cli ping`, port 6379.
  - Network `cinebook`.
- `infra/postgres/init/01-create-databases.sh`: creates databases `cinebook_auth`,
  `cinebook_catalog`, `cinebook_booking`, `cinebook_payment`, `cinebook_notification`,
  each with its own login role and password (from env, with dev defaults), and grants
  each role access to its own database only.
- `scripts/dev.sh` with subcommands `up`, `down`, `logs [service]`, `ps`, `reset`
  (down plus delete volumes, asks for confirmation). It builds the `-f` list from
  **every** `infra/compose/*.yml` sorted by name, so later phases only add files.
- `scripts/wait-for-healthy.sh`: waits until all containers report healthy (timeout 90 s).

### 11. CI
- `.github/workflows/ci.yml` on push and pull request: checkout, pnpm setup (from the
  `packageManager` field), Node 24 with pnpm cache, `pnpm install --frozen-lockfile`,
  `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test`,
  `pnpm test:integration` (Docker is available on `ubuntu-latest`, so Testcontainers works).

### 12. Docs
- `docs/dev-setup.md`: prerequisites (Node 24, pnpm 9, Docker), first-time setup,
  the `dev.sh` commands, how to run unit vs integration tests, troubleshooting
  (port already in use, Docker not running).

---

## Acceptance criteria (run every one; paste the results in the report)
1. `pnpm install` succeeds with no peer-dependency errors.
2. `pnpm build` builds every package.
3. `pnpm check` passes (lint + typecheck + unit tests).
4. `pnpm test:integration` passes (Docker running).
5. `cp .env.example .env && ./scripts/dev.sh up && ./scripts/wait-for-healthy.sh` → both containers healthy.
6. `docker compose -p cinebook exec postgres psql -U $POSTGRES_USER -c '\l'` lists all five `cinebook_*` databases.
7. `./scripts/dev.sh down` stops everything cleanly.
8. `git status` shows no files outside this phase's ownership list (besides `pnpm-lock.yaml`, which this phase also owns).

## Report
Write `reports/phase-01-report.md` using the template in spec section 12.
