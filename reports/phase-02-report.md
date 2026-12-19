# Phase 02 report

## 1. Summary
- Implemented `@cinebook/contracts/auth` (`SignupBody`, `LoginBody`, `AuthUser`, `AuthResponse`, `AccessTokenClaims`) with unit tests.
- Built `@cinebook/auth-service` (port `4001`, Postgres `cinebook_auth`) with SQL migrations (`citext`, `users`, `refresh_tokens`), argon2id password hashing, ES256 JWT signing with JWKS (`/internal/jwks.json`), SHA-256 hashed opaque rotating refresh tokens (`cb_refresh` httpOnly cookie) with `SELECT ... FOR UPDATE` reuse detection, constant-time login dummy hash verification, and idempotent admin/demo seeding.
- Built `@cinebook/gateway` (port `8080`, stateless) with a file-based dynamic route registry (`src/routes.d/*.routes.{ts,js}`), CORS allow-list, spoofable identity-header stripping, ES256 remote JWKS verification (`jose`), atomic Redis sliding-window rate limiter with **fail-open** 250 ms timeout, per-target circuit breaker, `http-proxy-middleware` v3 proxying, and `GET /api/admin/health` fan-out.
- Added multi-stage multi-arch Dockerfiles (`node:24-alpine`, non-root `node` user, `HEALTHCHECK`), Compose overlays (`01-host-ports.yml` with `!override` and `10-auth-gateway.yml` under `profiles: ["app"]`), and ADRs `0001` and `0002`.
- Passed `pnpm install --frozen-lockfile`, `pnpm format:check`, `pnpm build`, `pnpm check` (37 unit tests), all integration tests (24 tests including 10-way parallel refresh race, 11th-login 429, breaker fast-fail, and Redis-stopped fail-open), multi-arch `docker buildx build --platform linux/amd64,linux/arm64` for both images, and full local + containerized curl auth flows and spoof checks.

## 2. Files created
```text
docs/adr/0001-jwt-asymmetric-keys-and-gateway-auth.md
docs/adr/0002-rate-limit-fail-open.md
infra/compose/01-host-ports.yml
infra/compose/10-auth-gateway.yml
packages/contracts/src/auth.test.ts
packages/contracts/src/auth.ts
reports/phase-02-report.md
services/auth-service/
  .env.example
  Dockerfile
  package.json
  tsconfig.json
  vitest.config.ts
  vitest.integration.config.ts
  migrations/001_init.sql
  src/app.ts
  src/config.ts
  src/main.ts
  src/controllers/auth.controller.ts
  src/lib/crypto.test.ts
  src/lib/crypto.ts
  src/lib/jwt.ts
  src/repositories/auth.repository.ts
  src/routes/auth.routes.ts
  src/scripts/generate-keys.ts
  src/scripts/migrate.ts
  src/services/auth.service.ts
  tests/auth.integration.test.ts
services/gateway/
  .env.example
  Dockerfile
  package.json
  tsconfig.json
  vitest.config.ts
  vitest.integration.config.ts
  src/app.ts
  src/config.ts
  src/main.ts
  src/middleware/circuit-breaker.test.ts
  src/middleware/circuit-breaker.ts
  src/middleware/jwt.ts
  src/middleware/rate-limit.ts
  src/middleware/strip-headers.test.ts
  src/middleware/strip-headers.ts
  src/routes.d/auth.routes.ts
  src/routes/registry.test.ts
  src/routes/registry.ts
  src/routes/types.ts
  tests/gateway.integration.test.ts
```
Updated (generated via `pnpm install`):
```text
pnpm-lock.yaml
```

## 3. Files outside my ownership that I touched
None.

## 4. Commands run and results

### Host toolchain check — PASS
```text
Docker Compose version v5.1.1   (>= 2.24.4, supports !override)
v24.18.0                        (Node.js)
9.15.9                          (pnpm)
```

### 1. `pnpm install --frozen-lockfile` — PASS
```text
Scope: all 10 workspace projects
Lockfile is up to date, resolution step is skipped
Already up to date

Done in 1.1s using pnpm v9.15.9
```

### 2. `pnpm format:check`, `pnpm build`, and `pnpm check` — PASS
```text
Checking formatting...
All matched files use Prettier code style!

 Tasks:    9 successful, 9 total   (build)
 Tasks:    17 successful, 17 total (lint + typecheck + unit tests)
  Time:    2.932s
```

### 3. `pnpm test:integration` — PASS (after fail-open timeout fix in gateway)
Initial full run (`db`, `redis`, `auth-service` passed; `gateway` caught an `ioredis` offline-queue hang when Redis stopped):
```text
@cinebook/redis:test:integration:  ✓ tests/redis.integration.test.ts (2 tests) 6062ms
@cinebook/db:test:integration:     ✓ tests/db.integration.test.ts (5 tests)
@cinebook/auth-service:test:integration:  ✓ tests/auth.integration.test.ts (9 tests) 16840ms
@cinebook/auth-service:test:integration:    ✓ 6. parallel refresh race (10 concurrent calls) yields exactly 1 x 200 and 9 x 401  525ms
```
After adding a 250 ms `Promise.race` timeout in `services/gateway/src/middleware/rate-limit.ts`, re-ran `pnpm --filter @cinebook/gateway test:integration`:
```text
 ✓ tests/gateway.integration.test.ts (8 tests) 11511ms
   ✓ @cinebook/gateway integration > 4. /api/admin/health returns 403 for USER and 200 for ADMIN  511ms
   ✓ @cinebook/gateway integration > 5. login rate limit returns 429 with Retry-After on the 11th attempt within a minute  2329ms
   ✓ @cinebook/gateway integration > 8. fails open when Redis is stopped  1161ms

 Test Files  1 passed (1)
      Tests  8 passed (8)
```

### 4 & 5. Local run (`./scripts/dev.sh up`, auth-service + gateway) + curl flow + spoof check — PASS
Note: this host has an unrelated container (`ledger-redis`) on port `6379` **and** a native Windows PostgreSQL service listening on IPv4 `0.0.0.0:5432`. Both were avoided using gitignored root `.env` (`POSTGRES_HOST_PORT=5434`, `REDIS_HOST_PORT=6380`) via `infra/compose/01-host-ports.yml`.
```text
--- 0. Health ready ---
{"status":"ok","service":"auth-service","checks":{"db":"ok","redis":"ok"}}
{"status":"ok","service":"gateway","checks":{"redis":"ok","jwks":"ok"}}
--- 1. POST /api/auth/signup ---
HTTP/1.1 201 Created
RateLimit-Limit: 5
RateLimit-Remaining: 4
RateLimit-Reset: 1797708184
set-cookie: cb_refresh=<redacted>; Max-Age=604800; Path=/api/auth; Expires=Sat, 26 Dec 2026 19:22:03 GMT; HttpOnly; SameSite=Lax
{"hasAccessToken":true,"user":{"id":"01a28fc1-0c33-73c4-a8a2-1d448a998d31","email":"local-20261220005202@cinebook.dev","name":"Local User","role":"USER"},"expiresIn":900}
--- 2. POST /api/auth/login (save cookie jar) ---
HTTP 200
{"hasAccessToken":true,"user":{"id":"01a28fc1-0c33-73c4-a8a2-1d448a998d31","email":"local-20261220005202@cinebook.dev","name":"Local User","role":"USER"},"expiresIn":900}
--- 3. GET /api/auth/me (Bearer token) ---
{"id":"01a28fc1-0c33-73c4-a8a2-1d448a998d31","email":"local-20261220005202@cinebook.dev","name":"Local User","role":"USER"}
HTTP 200
--- 4. POST /api/auth/refresh (cookie jar) ---
HTTP 200
{"hasAccessToken":true,"user":{"id":"01a28fc1-0c33-73c4-a8a2-1d448a998d31","email":"local-20261220005202@cinebook.dev","name":"Local User","role":"USER"},"expiresIn":900}
--- 5. POST /api/auth/logout ---
HTTP 204
--- 6. Spoof check: GET /api/auth/me with x-user-id only ---
{"error":{"code":"UNAUTHORIZED","message":"Authentication required","requestId":"01a28fc1-0df7-7ea3-9f37-6f587b80e941"}}
HTTP 401
```

### 6. Multi-arch Docker builds (`linux/amd64,linux/arm64`) — PASS
- `docker buildx build --platform linux/amd64,linux/arm64 -f services/auth-service/Dockerfile -t cinebook/auth-service:test .` → exit `0` (6m10s, incl. `argon2@0.41.1` on both arches)
- `docker buildx build --platform linux/amd64,linux/arm64 -f services/gateway/Dockerfile -t cinebook/gateway:test .` → exit `0` (5m33s)
```text
#78 naming to docker.io/cinebook/auth-service:test done
#64 naming to docker.io/cinebook/gateway:test done
```

### 7. `COMPOSE_PROFILES=app ./scripts/dev.sh up && ./scripts/wait-for-healthy.sh` + curl flow — PASS
```text
All containers are healthy.
NAME                      IMAGE                   COMMAND                  SERVICE        CREATED          STATUS                    PORTS
cinebook-auth-service-1   cinebook-auth-service   "docker-entrypoint.s…"   auth-service   16 seconds ago   Up 15 seconds (healthy)   4001/tcp
cinebook-gateway-1        cinebook-gateway        "docker-entrypoint.s…"   gateway        16 seconds ago   Up 9 seconds (healthy)    0.0.0.0:8080->8080/tcp, [::]:8080->8080/tcp
cinebook-postgres-1       postgres:17-alpine      "docker-entrypoint.s…"   postgres       16 minutes ago   Up 16 minutes (healthy)   0.0.0.0:5434->5432/tcp, [::]:5434->5432/tcp
cinebook-redis-1          redis:7.4-alpine        "docker-entrypoint.s…"   redis          17 minutes ago   Up 17 minutes (healthy)   0.0.0.0:6380->6379/tcp, [::]:6380->6379/tcp
```
Containerized auth flow:
```text
{"status":"ok","service":"gateway","checks":{"redis":"ok","jwks":"ok"}}
POST /api/auth/signup  -> HTTP/1.1 201 Created (cb_refresh HttpOnly cookie, RateLimit-Limit: 5, RateLimit-Remaining: 4)
POST /api/auth/login   -> HTTP 200 (hasAccessToken: true)
GET  /api/auth/me      -> HTTP 200 (user returned)
POST /api/auth/refresh -> HTTP 200 (cookie rotated, hasAccessToken: true)
POST /api/auth/logout  -> HTTP 204
GET  /api/auth/me (spoofed x-user-id header only) -> HTTP 401 UNAUTHORIZED
```

### 8. `COMPOSE_PROFILES=app ./scripts/dev.sh down` — PASS
Stopped and removed `gateway`, `auth-service`, `redis`, `postgres`, and network `cinebook` cleanly (volumes preserved).

### 9. `git status --porcelain` (before writing this report) — PASS
```text
 M pnpm-lock.yaml
?? docs/adr/
?? docs/phases/phase-02.md
?? infra/compose/01-host-ports.yml
?? infra/compose/10-auth-gateway.yml
?? packages/contracts/src/auth.test.ts
?? packages/contracts/src/auth.ts
?? services/
```
(No `.env`, `node_modules`, `dist`, or `.turbo` files are untracked or modified; note that `docs/phases/phase-02.md` was already present before this phase began.)

## 5. Tests

| Package / Service | Unit Passed / Failed / Skipped | Integration Passed / Failed / Skipped |
| --- | --- | --- |
| `@cinebook/config` | 4 / 0 / 0 | N/A |
| `@cinebook/contracts` | 7 / 0 / 0 | N/A |
| `@cinebook/logger` | 3 / 0 / 0 | N/A |
| `@cinebook/http` | 7 / 0 / 0 | N/A |
| `@cinebook/db` | 2 / 0 / 0 | 5 / 0 / 0 |
| `@cinebook/redis` | 2 / 0 / 0 | 2 / 0 / 0 |
| `@cinebook/testing` | 1 / 0 / 0 | N/A |
| `@cinebook/auth-service` | 4 / 0 / 0 | 9 / 0 / 0 |
| `@cinebook/gateway` | 7 / 0 / 0 | 8 / 0 / 0 |
| **Total** | **37 / 0 / 0** | **24 / 0 / 0** |

Key Phase 02 tests:
- `@cinebook/contracts/auth`: `SignupBody` normalization/bounds, `LoginBody`, `AuthUser`, `AuthResponse`, `AccessTokenClaims`.
- `@cinebook/auth-service` unit: password policy (8–128), opaque token generation + deterministic SHA-256 hash, access token claims builder, `httpOnly`/`SameSite=Lax`/`Path=/api/auth` cookie options + parser.
- `@cinebook/auth-service` integration (9): signup + JWKS verification, duplicate case-insensitive signup `409 EMAIL_TAKEN`, constant-time login identical error body, refresh rotation, **reuse detection revoking the entire family**, **10-way parallel refresh race (1 × 200, 9 × 401)**, logout revoking family, `/auth/me` internal header enforcement + `/internal/users/:id`, idempotent seeding.
- `@cinebook/gateway` unit: route matching specificity order, missing target env var failure, duplicate route conflict failure, circuit breaker state machine (`CLOSED` → `OPEN` → `HALF_OPEN` → `CLOSED`/`OPEN` + window expiry), spoofable header stripping.
- `@cinebook/gateway` integration (8): public signup proxy + `Set-Cookie` passthrough, `/api/auth/me` auth + `x-user-id` forwarding, spoofed `x-user-id` stripped → 401, `/api/admin/health` 403 USER / 200 ADMIN, **11th login → 429 with `Retry-After`**, `x-request-id` propagated into `auth-service` logs, circuit breaker opens after 5 failures and fast-fails `< 50 ms`, **Redis stopped → fail open (201)**.

## 6. Deviations from the spec or phase file
- **Gateway does not call `@cinebook/http`'s `createApp()`:** `createApp()` attaches `express.json({ limit: '100kb' })` globally, which consumes request bodies before `http-proxy-middleware` v3 can stream POST/PUT/PATCH payloads upstream. Gateway builds its own Express 5 app directly while reusing `@cinebook/logger` and `@cinebook/redis`.
- **Dockerfiles copy explicit `tsconfig.json`, `src/`, and `migrations/` paths:** Because the repo has no root `.dockerignore`, copying whole `packages/` or `services/` directories overwrote Linux container `node_modules` with Windows host `node_modules`. Copying only source directories avoids this cleanly without modifying files outside Phase 02 ownership.
- **Additional utility dependencies justified:**
  - `jose` (`^5.9.6`): ES256 key generation/signing (`auth-service`) and remote JWKS verification (`gateway`).
  - `argon2` (`^0.41.1`): spec-mandated argon2id password hashing.
  - `http-proxy-middleware` (`^3.0.3`): phase-mandated gateway proxy.
  - `cors` (`^2.8.5` + `@types/cors`): standard Express allow-list CORS middleware with `credentials: true`.
  - `tsx` (`^4.19.3`): devDependency for `dev` / `migrate` / `keys:generate` scripts.
- **Local acceptance run used `node dist/main.js` for `auth-service`:** `pnpm --filter @cinebook/auth-service dev` (`tsx watch`) hung without binding port `4001` on this Windows host, while `node --env-file-if-exists=.env dist/main.js` bound immediately after migrations + seeding.
- **Not committed:** Leaving staging/committing to the human (consistent with Fix 01 workflow).
- **Where `REDIS_HOST_PORT=6380` (and `POSTGRES_HOST_PORT=5434`) must go:** `scripts/dev.sh` invokes `docker compose -p cinebook --env-file "$ROOT_DIR/.env" ...`. Put `REDIS_HOST_PORT=6380` (and `POSTGRES_HOST_PORT=5434` if native Windows Postgres occupies IPv4 `5432`) in the **root `.env`** file (gitignored).

## 7. Requested changes to earlier phases
1. **Add root `.dockerignore`** (`node_modules`, `dist`, `coverage`, `.env`, `.env.*`, `.git`, `.turbo`, `docs/design`) so future Dockerfiles can safely `COPY` workspace directories without pulling host `node_modules`.
2. **`@cinebook/http`:** add an optional `parseJson?: boolean` (default `true`) option on `createApp()` so proxy services like `gateway` can reuse `createApp()` without consuming request bodies before proxying.
3. **`@cinebook/redis`:** add optional `enableOfflineQueue?: boolean` and `commandTimeout?: number` options to `createRedis()` so fail-fast callers (like the gateway rate limiter) don't wait on `ioredis`'s offline queue when Redis disconnects.
4. **Phase 02 Dockerfile optimization (optional):** mount `--mount=type=cache,id=pnpm-store,target=/pnpm/store` with `--store-dir /pnpm/store` on `pnpm deploy` (or enable `inject-workspace-packages`) to avoid re-downloading tarballs during `pnpm deploy` in CI.

## 8. Open questions / risks
- **Native Windows Postgres on `5432` and `ledger-redis` on `6379`:** On this host, both default ports collide with pre-existing local services. Keep `POSTGRES_HOST_PORT=5434` and `REDIS_HOST_PORT=6380` in your gitignored root `.env` (and matching host URLs in `services/*/.env`). Inside Docker Compose (`COMPOSE_PROFILES=app`), services always talk over the internal network (`postgres:5432`, `redis:6379`).
- **`tsx watch` on Windows for `auth-service`:** Needs investigation if hot reload is desired locally (`node --watch --env-file-if-exists=.env dist/main.js` is a built-in Node 24 alternative).
- **`http-proxy-middleware` v3 deprecation warning:** Emits Node `DEP0060` (`util._extend` deprecated) from its transitive `http-proxy` dependency — harmless, upstream warning.

## 9. How to run what this phase built
```bash
# 1. Generate ES256 keys and create local gitignored .env files
cp services/auth-service/.env.example services/auth-service/.env
cp services/gateway/.env.example services/gateway/.env
pnpm --filter @cinebook/auth-service keys:generate   # paste the 3 JWT_* lines into services/auth-service/.env

# 2. If host ports 5432/6379 are busy, set in root .env (loaded by scripts/dev.sh):
#    POSTGRES_HOST_PORT=5434
#    REDIS_HOST_PORT=6380
#    and update DATABASE_URL / REDIS_URL in services/*/.env to match.

# 3. Install, format check, build, lint, typecheck, unit & integration tests
pnpm install --frozen-lockfile
pnpm format:check
pnpm build
pnpm check
pnpm test:integration

# 4. Run full stack in Docker Compose (from Git Bash on Windows)
COMPOSE_PROFILES=app ./scripts/dev.sh up
./scripts/wait-for-healthy.sh

# 5. Smoke-test through the gateway (http://localhost:8080)
curl -sS http://localhost:8080/health/ready
curl -sS -H "x-user-id: 01960d8a-7f5b-7000-8000-000000000099" http://localhost:8080/api/auth/me

# 6. Tear down cleanly
COMPOSE_PROFILES=app ./scripts/dev.sh down
```
