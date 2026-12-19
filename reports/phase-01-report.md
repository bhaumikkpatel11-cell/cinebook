# Phase 01 report

## 1. Summary
- Created the pnpm 9 (`pnpm@9.15.9`) + Turborepo monorepo skeleton with TypeScript strict ESM (`NodeNext`, `ES2023`), ESLint 9 flat config, Prettier, EditorConfig, `.nvmrc`, `.npmrc`, `.gitignore`, and root `.env.example`.
- Implemented all seven shared workspace packages: `@cinebook/config`, `@cinebook/logger`, `@cinebook/contracts` (`src/common.ts` with subpath exports), `@cinebook/http` (Express 5 + Helmet + Pino HTTP + Zod validation + internal trust + graceful shutdown + retry-aware `httpClient`), `@cinebook/db` (`pg.Pool` with session timeouts, `withTransaction` retrying `40P01`/`40001`, SQLSTATE helpers, `node-pg-migrate` runner, readiness check), `@cinebook/redis` (`ioredis` client, readiness check, typed Lua script helper), and `@cinebook/testing` (Testcontainers Postgres 17 / Redis 7.4 helpers and random test DB creator).
- Added Docker Compose base configuration (`infra/compose/00-base.yml`) for Postgres 17 and Redis 7.4, plus `infra/postgres/init/01-create-databases.sh` creating all five isolated `cinebook_*` service databases and roles.
- Added `scripts/dev.sh` (auto-merging `infra/compose/*.yml` in sorted order), `scripts/wait-for-healthy.sh` (90 s timeout), GitHub Actions CI workflow (`.github/workflows/ci.yml`), and developer setup docs (`docs/dev-setup.md`).
- Verified `pnpm install`, `pnpm build`, `pnpm check` (lint + typecheck + 23 unit tests), `pnpm format:check`, `bash -n` on all shell scripts, and `docker compose config --quiet`.
- **Pending (Docker Desktop not running):** Acceptance criteria 4–7 (`pnpm test:integration`, `./scripts/dev.sh up && ./scripts/wait-for-healthy.sh`, `psql -c '\l'`, and `./scripts/dev.sh down`) have not been run yet because the Docker Desktop daemon is stopped. Criterion 8 (`git status`) could not be run because the workspace is not yet initialized as a git repository.

## 2. Files created
```text
.editorconfig
.env.example
.github/workflows/ci.yml
.gitignore
.npmrc
.nvmrc
.prettierignore
.prettierrc.json
docs/dev-setup.md
eslint.config.js
infra/compose/00-base.yml
infra/postgres/init/01-create-databases.sh
package.json
packages/config/
  README.md
  package.json
  tsconfig.json
  vitest.config.ts
  src/index.ts
  src/index.test.ts
packages/contracts/
  README.md
  package.json
  tsconfig.json
  vitest.config.ts
  src/common.ts
  src/common.test.ts
packages/db/
  README.md
  package.json
  tsconfig.json
  vitest.config.ts
  vitest.integration.config.ts
  src/index.ts
  src/index.test.ts
  tests/db.integration.test.ts
packages/http/
  README.md
  package.json
  tsconfig.json
  vitest.config.ts
  src/app.ts
  src/app.test.ts
  src/client.ts
  src/errors.ts
  src/index.ts
  src/middleware.ts
  src/server.ts
packages/logger/
  README.md
  package.json
  tsconfig.json
  vitest.config.ts
  src/index.ts
  src/index.test.ts
packages/redis/
  README.md
  package.json
  tsconfig.json
  vitest.config.ts
  vitest.integration.config.ts
  src/index.ts
  src/index.test.ts
  tests/redis.integration.test.ts
packages/testing/
  README.md
  package.json
  tsconfig.json
  vitest.config.ts
  src/index.ts
  src/index.test.ts
pnpm-lock.yaml
pnpm-workspace.yaml
reports/phase-01-report.md
scripts/dev.sh
scripts/wait-for-healthy.sh
tsconfig.base.json
turbo.json
```

## 3. Files outside my ownership that I touched
None.

## 4. Commands run and results

### 1. `pnpm install` — PASS
```text
devDependencies:
+ @eslint/js 9.39.5 (10.0.1 is available)
+ @types/node 22.20.8 (26.6.12 is available)
+ eslint 9.39.5 (10.17.0 is available) deprecated
+ eslint-config-prettier 10.2.0
+ prettier 3.10.3
+ turbo 2.11.17
+ typescript 5.9.3 (7.1.2 is available)
+ typescript-eslint 8.76.0

Done in 40s using pnpm v9.15.9
```
No peer-dependency errors. (`cpu-features`/`ssh2` optional native bindings from `testcontainers` fell back cleanly because Visual Studio C++ Build Tools are not installed on this Windows host.)

### 2. `pnpm build` — PASS
```text
@cinebook/db:build: > @cinebook/db@0.1.0 build E:\project\cinebook\packages\db
@cinebook/db:build: > tsc -p tsconfig.json
@cinebook/db:build:

 Tasks:    7 successful, 7 total
Cached:    4 cached, 7 total
  Time:    3.891s
```

### 3. `pnpm check` (`lint && typecheck && test`) — PASS
```text
@cinebook/http:test:  ✓ src/app.test.ts (7 tests) 159ms
@cinebook/http:test:  Test Files  1 passed (1)
@cinebook/http:test:       Tests  7 passed (7)
@cinebook/testing:test:  ✓ src/index.test.ts (1 test) 3ms
@cinebook/testing:test:  Test Files  1 passed (1)
@cinebook/testing:test:       Tests  1 passed (1)

 Tasks:    9 successful, 9 total
Cached:    2 cached, 9 total
  Time:    14.92s
```
All 7 lint tasks, 7 typecheck tasks, and 7 unit test tasks passed.

### 3b. `pnpm format` and `pnpm format:check` — PASS
```text
> cinebook@ format:check E:\project\cinebook
> prettier --check .

Checking formatting...
All matched files use Prettier code style!
```

### 3c. Shell syntax & Compose config checks — PASS
- `bash -n scripts/dev.sh scripts/wait-for-healthy.sh infra/postgres/init/01-create-databases.sh` → exited with code 0 (no errors).
- `docker compose -p cinebook -f infra/compose/00-base.yml config --quiet` → `compose config OK` (exited with code 0).

### 4. `pnpm test:integration` — BLOCKED (Docker Desktop not running)
```text
failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine; check if the path is correct and if the daemon is running: open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.
```

### 5. `cp .env.example .env && ./scripts/dev.sh up && ./scripts/wait-for-healthy.sh` — BLOCKED (Docker Desktop not running)
Not run yet; requires Docker Desktop daemon.

### 6. `docker compose -p cinebook exec postgres psql -U $POSTGRES_USER -c '\l'` — BLOCKED (Docker Desktop not running)
Not run yet; requires Docker Desktop daemon.

### 7. `./scripts/dev.sh down` — BLOCKED (Docker Desktop not running)
Not run yet; requires Docker Desktop daemon.

### 8. `git status` — NOT A GIT REPOSITORY
```text
fatal: not a git repository (or any of the parent directories): .git
```
Manually verified via `Get-ChildItem` that every file in the workspace (outside `node_modules`, `dist`, `.turbo`, and the human-owned `docs/spec/`, `docs/phases/`, `docs/design/`) is listed in the Phase 01 ownership list.

## 5. Tests

| Package | Unit Passed / Failed / Skipped | Integration Passed / Failed / Skipped |
| --- | --- | --- |
| `@cinebook/config` | 4 / 0 / 0 | N/A |
| `@cinebook/contracts` | 4 / 0 / 0 | N/A |
| `@cinebook/logger` | 3 / 0 / 0 | N/A |
| `@cinebook/http` | 7 / 0 / 0 | N/A |
| `@cinebook/db` | 2 / 0 / 0 | Pending (Docker stopped) |
| `@cinebook/redis` | 2 / 0 / 0 | Pending (Docker stopped) |
| `@cinebook/testing` | 1 / 0 / 0 | N/A |
| **Total** | **23 / 0 / 0** | **Pending (Docker stopped)** |

Key unit tests passing:
- `@cinebook/config`: valid env + defaults + frozen object; `PORT` coercion; lists every missing/invalid key; never leaks secret/raw values in errors.
- `@cinebook/contracts`: `Role` enum; `uuid`, `isoDateTime`, `paise`; `ErrorResponse` shape; `cursorPage` schema helper.
- `@cinebook/logger`: redacts `req.headers.authorization`, `req.headers.cookie`, top-level and nested `password`/`token`/`refreshToken`; preserves `requestContext` across `await`; isolates concurrent request contexts.
- `@cinebook/http`: `/health/live` and `/health/ready` 200; `/health/ready` 503 on failing check; echoes/generates UUID v7 `x-request-id`; Zod → 400 `VALIDATION_FAILED` + query stored on `res.locals.query`; `AppError` and 404 spec error shape; unknown 500 hides message/stack in production; `trustInternal` ignores identity headers when token is missing or wrong and enforces `requireAuth`/`requireRole`.
- `@cinebook/db`: `isUniqueViolation` (with/without constraint), `isDeadlock` (`40P01`), `isSerializationFailure` (`40001`).
- `@cinebook/redis`: `checkRedis` ok/fail; `defineScript` registration and invocation.
- `@cinebook/testing`: `buildDatabaseUrl` swaps DB name while preserving credentials/query.

Integration tests written and ready (pending Docker Desktop):
- `packages/db/tests/db.integration.test.ts`: `checkDb` + session timeouts (`statement_timeout=5s`, `lock_timeout=3s`, `idle_in_transaction_session_timeout=10s`), commit, rollback on throw, retry-then-succeed on injected `40P01`, real deadlock between two transactions locking rows 1 and 2 in opposite order.
- `packages/redis/tests/redis.integration.test.ts`: `checkRedis` ping, atomic compare-and-delete Lua script.

## 6. Deviations from the spec or phase file
- **Zod version pinned to `^3.24.4`**: kept on Zod 3 to match standard `.issues`/`ZodObject` conventions cleanly across all packages.
- **`@cinebook/db` session timeouts**: passed via `pg.Pool`'s startup `options` string (`-c statement_timeout=... -c lock_timeout=... -c idle_in_transaction_session_timeout=...`) instead of an async `pool.on('connect')` listener, because `pg` does not await async `connect` handlers before returning the client to callers.
- **`@cinebook/testing` avoids importing `@cinebook/db`**: calls `pg` and `node-pg-migrate` directly so the workspace dependency graph stays acyclic (`@cinebook/db` has `@cinebook/testing` as a `devDependency`).
- **`pnpm@9.15.9` installed globally**: `pnpm` was not preinstalled on this machine; installed exact version `9.15.9` and pinned it in `packageManager`.
- **Docker acceptance tests deferred**: Docker Desktop was stopped during this run, so criteria 4–7 are marked blocked instead of claiming they passed.
- **No `README.md` created**: per Phase 01 ownership rules (`README.md` belongs to Phase 10).
- **Prettier ran after `pnpm build`/`pnpm check`**: Prettier reformatted whitespace in 11 files (`docs/dev-setup.md`, 7 `package.json` files, `packages/http/src/app.ts`, `packages/http/src/app.test.ts`, `packages/logger/src/index.test.ts`). Re-run `pnpm check` alongside `pnpm test:integration` once Docker Desktop is started.

## 7. Requested changes to earlier phases
None (this is Phase 01).

## 8. Open questions / risks
- **Docker Desktop not running**: Acceptance criteria 4–7 must be executed once Docker Desktop is started to confirm Testcontainers (Postgres 17 + Redis 7.4), the init script creating the five `cinebook_*` DBs, and `dev.sh`/`wait-for-healthy.sh` end-to-end.
- **Not a git repository**: The workspace directory does not have `.git` yet. Run `git init` if you want `git status` verification and version control before starting Phase 02.
- **Windows shell line endings**: `.editorconfig` enforces LF for `*.sh`; if git is initialized on Windows, ensure `core.autocrlf=false` or add `.gitattributes` so `infra/postgres/init/01-create-databases.sh` keeps LF line endings when mounted into Linux containers.
- **ESLint 9 deprecation notice**: `pnpm install` warned that `eslint@9.39.5` is deprecated (10.x available). Left on 9.x for compatibility with `typescript-eslint@8` and standard flat configs.

## 9. How to run what this phase built

```bash
# 1. Copy env defaults
cp .env.example .env

# 2. Install dependencies (already done once)
pnpm install

# 3. Build, lint, typecheck, format check, and run unit tests
pnpm build
pnpm format:check
pnpm check

# 4. With Docker Desktop running: run integration tests
pnpm test:integration

# 5. Start Postgres 17 + Redis 7.4 and verify health + databases
./scripts/dev.sh up
./scripts/wait-for-healthy.sh
docker compose -p cinebook exec postgres psql -U cinebook_admin -c '\l'

# 6. Stop everything cleanly
./scripts/dev.sh down
```
