# Phase 02 — Auth service + API gateway

> Read `docs/spec/00-project-spec.md` fully first. Follow its conventions and
> THE OWNERSHIP RULE (section 4). Phase 01 and Fix 01 are done: use the shared
> packages (`@cinebook/config`, `logger`, `http`, `db`, `redis`, `contracts`,
> `testing`) instead of re-implementing anything they already do.

## Goal
1. **auth-service**: signup, login, refresh-token rotation with reuse detection,
   logout, `me`, roles, and a seeded admin and demo user.
2. **gateway**: the only public entry point. It verifies JWTs, strips spoofed
   identity headers, rate limits with Redis, proxies to services through a
   **file-based route registry**, adds a circuit breaker per target, and
   propagates request IDs.
3. Both run locally with `pnpm dev` and in Docker Compose.

## Files this phase OWNS
```
/services/auth-service/**
/services/gateway/**
/packages/contracts/src/auth.ts
/packages/contracts/src/auth.test.ts
/infra/compose/01-host-ports.yml
/infra/compose/10-auth-gateway.yml
/docs/adr/0001-jwt-asymmetric-keys-and-gateway-auth.md
/docs/adr/0002-rate-limit-fail-open.md
/reports/phase-02-report.md
/pnpm-lock.yaml                     (through pnpm only)
```
Never edit Phase 01 files. If a shared package is missing something you need,
implement it inside your own service and list it under "Requested changes to
earlier phases" in the report.

**Version rule:** use the same major versions the Phase 01 packages already use
(Zod 3, Express 5, `pg`, `ioredis`, Vitest, TypeScript). Check
`packages/*/package.json` before adding a dependency.

---

## Part A — Service layout (both services follow this)
```
services/<name>/
├── package.json          name @cinebook/<name>, private, type module
├── tsconfig.json         extends ../../tsconfig.base.json
├── vitest.config.ts  vitest.integration.config.ts
├── .env.example
├── Dockerfile
├── migrations/           (auth only)
├── src/
│   ├── main.ts           load config → create deps → createApp → startServer
│   ├── config.ts         Zod env schema via loadConfig
│   ├── app.ts            builds the Express app (exported for tests)
│   ├── routes/  controllers/  services/  repositories/  middleware/
└── tests/                integration tests (Testcontainers)
```
Scripts: `dev` (`tsx watch` loading `.env` if it exists), `build` (`tsc`),
`start` (`node dist/main.js`), `lint`, `typecheck`, `test`, `test:integration`,
and `migrate` (auth only).

**Dockerfile** (one pattern for both): multi-stage on `node:24-alpine`, enable
corepack with the pinned pnpm, install with the lockfile, build only this service
and its workspace dependencies, `pnpm deploy --filter @cinebook/<name> --prod /out`,
final stage copies `/out`, runs as user `node`, `EXPOSE` its port, a `HEALTHCHECK`
that calls `/health/live` with Node's `fetch`, `CMD ["node","dist/main.js"]`.
It must build for both `linux/amd64` and `linux/arm64`.

---

## Part B — auth-service (port 4001, DB `cinebook_auth`)

### Config (`.env.example`)
`PORT=4001`, `DATABASE_URL`, `REDIS_URL` (readiness only), `INTERNAL_TOKEN`,
`JWT_PRIVATE_KEY` (PEM, base64-encoded), `JWT_PUBLIC_KEY` (PEM, base64),
`JWT_KEY_ID`, `JWT_ISSUER=cinebook-auth`, `JWT_AUDIENCE=cinebook`,
`ACCESS_TOKEN_TTL_SEC=900`, `REFRESH_TOKEN_TTL_DAYS=7`, `COOKIE_SECURE=false`,
`ADMIN_EMAIL`, `ADMIN_PASSWORD`, `DEMO_EMAIL=demo@cinebook.dev`, `DEMO_PASSWORD`, `LOG_LEVEL`.

Add a script `pnpm --filter @cinebook/auth-service keys:generate` that creates an
ES256 key pair with `jose` and prints the three `JWT_*` lines to paste into `.env`.
Never commit real keys.

### Migrations (`node-pg-migrate`, SQL files)
```sql
CREATE EXTENSION IF NOT EXISTS citext;
users(id uuid PK, email citext UNIQUE NOT NULL, name text NOT NULL,
      password_hash text NOT NULL, role text NOT NULL DEFAULT 'USER'
      CHECK (role IN ('USER','ADMIN')), version int NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())
refresh_tokens(id uuid PK, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
      family_id uuid NOT NULL, token_hash text UNIQUE NOT NULL,
      expires_at timestamptz NOT NULL, revoked_at timestamptz, replaced_by uuid,
      user_agent text, ip inet, created_at timestamptz NOT NULL DEFAULT now())
INDEX refresh_tokens(family_id); INDEX refresh_tokens(user_id) WHERE revoked_at IS NULL;
```
Migrations run on startup (`runMigrations`) and through `pnpm migrate`.

### Behaviour
- **Passwords:** argon2id (`argon2` package, default params). Policy: 8–128 chars.
- **Access token:** JWT ES256 signed with `jose`, header `kid`; claims `sub`, `role`,
  `name`, `iss`, `aud`, `iat`, `exp` (15 min).
- **Refresh token:** 32 random bytes as base64url, opaque; only its SHA-256 hash is
  stored. Sent as cookie `cb_refresh`: httpOnly, `SameSite=Lax`, `Path=/api/auth`,
  `Secure` from config, 7-day max age.
- **Rotation with reuse detection:** `/refresh` runs in one transaction with
  `SELECT … FOR UPDATE` on the token row:
  - valid, not revoked, not expired → revoke it, insert a new token in the same
    `family_id`, set `replaced_by`, return a new access token and cookie.
  - already revoked (reuse = probable theft) → revoke **every** token in that family,
    clear the cookie, 401 `REFRESH_REUSED`.
  - unknown or expired → 401 `INVALID_REFRESH`.
  The row lock guarantees that two parallel refreshes with the same token produce
  exactly one success.
- **Login:** constant-time behaviour. When the email does not exist, still run
  argon2 verify against a fixed dummy hash. One generic error: 401 `INVALID_CREDENTIALS`.
- **Signup:** duplicate email → 409 `EMAIL_TAKEN` (catch the unique violation; do not
  pre-check with a SELECT).
- **Logout:** revoke the whole family of the presented refresh token, clear the cookie, 204.
- **Seeding:** on startup, idempotently create the admin (`ADMIN`) and demo (`USER`)
  accounts from config if they don't exist (`INSERT … ON CONFLICT (email) DO NOTHING`).

### Endpoints (paths as the service sees them; the gateway maps `/api/auth/*` here)
| Method | Path | Notes |
|---|---|---|
| POST | `/auth/signup` | `{ email, password, name }` → 201 `AuthResponse` + cookie |
| POST | `/auth/login` | `{ email, password }` → 200 `AuthResponse` + cookie |
| POST | `/auth/refresh` | cookie → 200 `AuthResponse` + new cookie |
| POST | `/auth/logout` | cookie → 204 |
| GET | `/auth/me` | needs identity headers (via `trustInternal` + `requireAuth`) → `AuthUser` |
| GET | `/internal/users/:id` | internal token required → `{ id, email, name, role }` |
| GET | `/internal/jwks.json` | public JWKS (no token needed) — the gateway reads this |

`AuthResponse = { user: AuthUser, accessToken: string, expiresIn: number }`.

### Contracts — `packages/contracts/src/auth.ts`
Zod schemas and types: `SignupBody`, `LoginBody`, `AuthUser`, `AuthResponse`,
`AccessTokenClaims`. Unit tests in `auth.test.ts`.

---

## Part C — gateway (port 8080, no database)

### Config (`.env.example`)
`PORT=8080`, `REDIS_URL`, `INTERNAL_TOKEN`, `AUTH_JWKS_URL=http://localhost:4001/internal/jwks.json`,
`JWT_ISSUER`, `JWT_AUDIENCE`, `WEB_ORIGINS=http://localhost:5173` (comma list),
`TRUST_PROXY=1`, `SERVICE_AUTH_URL=http://localhost:4001`, and later phases add more
`SERVICE_<NAME>_URL` values in their own route files' docs.

### Route registry (the extension point for every later phase)
- At startup the gateway reads every file in `src/routes.d/` (compiled to
  `dist/routes.d/*.routes.js`), dynamic-imports each, and collects their default exports.
- Each file default-exports `RouteDef[]`:
  ```ts
  type RouteDef = {
    method?: 'GET'|'POST'|'PUT'|'PATCH'|'DELETE'|'*';   // default '*'
    path: string;            // express-style, e.g. '/api/auth/me' or '/api/movies/:id'
    prefix?: boolean;        // true = match path and everything below it
    target: string;          // env var name holding the base URL, e.g. 'SERVICE_AUTH_URL'
    rewrite?: [from: string, to: string];  // e.g. ['/api/auth', '/auth']
    auth: 'public' | 'optional' | 'user' | 'admin';
    rateLimit?: { points: number; windowSec: number; by: 'ip' | 'user' };
    ws?: boolean;            // websocket upgrade (used in Phase 8)
  };
  ```
- Matching: most specific route first (exact before prefix; longer paths first;
  specific method before `'*'`). Unknown `/api/*` path → 404 in the spec error shape.
- Startup fails loudly if a route names a `target` env var that isn't set, or if two
  routes conflict (same method + same path).
- This phase adds only `src/routes.d/auth.routes.ts`:
  signup and login are public with strict limits (signup 5/min/IP, login 10/min/IP),
  refresh and logout are public with 30/min/IP, and `/api/auth/me` needs `user`.

### Request pipeline (in this order)
1. Request ID: reuse `x-request-id` or create one.
2. CORS with an allow-list from `WEB_ORIGINS`, `credentials: true`.
3. **Strip spoofable headers** from every incoming request: `x-user-id`,
   `x-user-role`, `x-internal-token`, and any `x-forwarded-user*`.
4. Route match.
5. Auth: read `Authorization: Bearer`, verify with `jose` `createRemoteJWKSet`
   (JWKS cached, refreshed on unknown `kid`), check `iss`, `aud`, `exp`.
   `user` → 401 without a valid token; `admin` → 403 when role ≠ ADMIN; `optional` →
   attach identity if the token is valid, continue anonymously if not.
6. Rate limit: Redis **sliding window** (sorted set + Lua, atomic). Global default
   300 requests/min per IP, plus the route's own rule. Send `RateLimit-Limit`,
   `RateLimit-Remaining`, `RateLimit-Reset`; on 429 also send `Retry-After`.
   If Redis is down, **fail open** (allow and log a warning). Explain why in ADR 0002.
7. Circuit breaker per target (write it yourself, about 60 lines, unit-tested):
   5 failures (network error, timeout, or 5xx) within 10 s → open for 15 s → fast
   503 `SERVICE_UNAVAILABLE` → half-open lets 1 trial request through.
8. Proxy with `http-proxy-middleware` v3: apply `rewrite`, set `x-internal-token`,
   `x-user-id`, `x-user-role` (when authenticated) and `x-request-id`; pass cookies
   and `Set-Cookie` through; 10 s proxy timeout → 504 `UPSTREAM_TIMEOUT`.
9. Access log with route, target, status, duration, userId.

### Gateway's own endpoints
- `/health/live`, `/health/ready` (Redis + JWKS reachable).
- `GET /api/admin/health` (admin): calls every distinct target's `/health/ready`
  in parallel with a 2 s timeout and returns `{ service: { status, latencyMs } }`.

---

## Part D — Docker Compose
- `infra/compose/01-host-ports.yml`: let host ports be changed through env vars,
  because the developer's machine already has another Redis on 6379:
  ```yaml
  services:
    postgres:
      ports: !override
        - "${POSTGRES_HOST_PORT:-5432}:5432"
    redis:
      ports: !override
        - "${REDIS_HOST_PORT:-6379}:6379"
  ```
  `!override` needs Docker Compose ≥ 2.24.4; check `docker compose version` and report it.
  Check how `scripts/dev.sh` loads env (which `.env` file compose reads) and document in
  the report exactly where `REDIS_HOST_PORT=6380` must go for this to work. Do not edit
  `dev.sh` or the root `.env.example`.
- `infra/compose/10-auth-gateway.yml`: `auth-service` and `gateway` built from their
  Dockerfiles (build context = repo root), both under `profiles: ["app"]` so the
  default `dev.sh up` still starts only Postgres + Redis, and
  `COMPOSE_PROFILES=app ./scripts/dev.sh up` starts everything. Use `env_file` with
  `required: false` pointing at each service's `.env`, and `environment` overrides
  for in-network URLs (`postgres:5432`, `redis:6379`, `http://auth-service:4001`).
  `depends_on` with `condition: service_healthy`. Only the gateway publishes a port (8080).

---

## Part E — Tests
**auth-service unit:** password policy, token hashing, claims builder, cookie options.

**auth-service integration (Testcontainers Postgres + Redis):**
1. signup → 201, cookie set, token verifies against the JWKS
2. duplicate signup → 409 `EMAIL_TAKEN`
3. login wrong password → 401; unknown email → 401 with the same body
4. refresh rotates: old token rejected afterwards, new one works
5. **reuse detection:** use token A, rotate to B, present A again → 401 `REFRESH_REUSED`, and B is now revoked too
6. **parallel refresh race:** send 10 concurrent refreshes with the same token → exactly 1 × 200 and 9 × 401
7. logout revokes the family
8. `/auth/me` without internal headers → 401; with them → user
9. seeding is idempotent (start twice → still one admin)

**gateway unit:** route matching order, conflict detection, circuit breaker state machine, header stripping.

**gateway integration (Testcontainers Redis + the real auth-service app started in-process on a random port):**
1. public route proxied (signup through the gateway works, cookie passes through)
2. `/api/auth/me` without a token → 401; with a token → 200 and auth received `x-user-id`
3. a client-sent `x-user-id: <admin id>` with no token is stripped → still 401
4. `/api/admin/health` as a USER → 403, as ADMIN → 200
5. login rate limit: the 11th attempt in a minute → 429 with `Retry-After`
6. `x-request-id` sent by the client appears in auth-service's logs or response header
7. target down → after 5 failures the breaker opens and the next call returns 503 in < 50 ms
8. Redis stopped → requests still succeed (fail open)

---

## Part F — ADRs (short: context, decision, alternatives, consequences)
- `0001-jwt-asymmetric-keys-and-gateway-auth.md`: why ES256 + JWKS (services never hold
  the signing key; the gateway verifies locally without calling auth on every request),
  why refresh rotation with reuse detection, why the gateway strips identity headers.
- `0002-rate-limit-fail-open.md`: availability vs. abuse trade-off, and when you would
  choose fail-closed instead (for example, payments).

---

## Acceptance criteria (run every one; paste results in the report)
1. `pnpm install --frozen-lockfile` (after your deps are added and the lockfile committed by you)
2. `pnpm format:check` and `pnpm check` pass
3. `pnpm test:integration` passes, including the 10-way refresh race and the 11th-login 429
4. Local run: infra via `./scripts/dev.sh up`, then `pnpm --filter @cinebook/auth-service dev`
   and `pnpm --filter @cinebook/gateway dev`, then with curl through `http://localhost:8080`:
   signup → login → `/api/auth/me` with the token → refresh (cookie jar) → logout. Paste the transcript.
5. Spoof check: `curl -H "x-user-id: <some id>" http://localhost:8080/api/auth/me` → 401
6. `docker buildx build --platform linux/amd64,linux/arm64` succeeds for both Dockerfiles
   (a build without `--push` or `--load` is fine)
7. `COMPOSE_PROFILES=app ./scripts/dev.sh up && ./scripts/wait-for-healthy.sh` → postgres,
   redis, auth-service and gateway all healthy; repeat check 4 against the containers
8. `./scripts/dev.sh down`
9. `git status --porcelain` shows only files in this phase's ownership list

## Report
Write `reports/phase-02-report.md` using the spec's section 12 template.
