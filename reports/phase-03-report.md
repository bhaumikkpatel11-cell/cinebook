# Phase 03 report

## 1. Summary
- **Part 0 follow-ups applied:** added root `.dockerignore`, added `parseJson?: boolean` to `@cinebook/http`'s `createApp()`, added `enableOfflineQueue`/`commandTimeout`/`maxRetriesPerRequest` pass-through options to `@cinebook/redis`'s `createRedis()`, added `targetDefault?: string` to the gateway route registry, and replaced `tsx watch` with `tsc --watch` + `node --watch` via `concurrently` in `auth-service` and `gateway` (verified all 3 services bind their ports on Windows).
- Implemented `@cinebook/contracts/catalog` (`ScreenLayout` with full structural superRefine validation, `Tier`, `PricedTier`, `City`, `MovieSummary`, `MovieDetail`, `MovieListQuery`, `MovieShowsQuery`, `TheaterShows`, `ShowDetail`, `InternalShowDetail`, and admin CRUD input/patch schemas) plus unit tests.
- Built `@cinebook/catalog-service` (port `4002`, DB `cinebook_catalog`) with migrations (`btree_gist`, `pg_trgm`, `cinebook_cleanup_end` immutable helper, `no_overlap` exclusion constraint with 20-min cleanup gap, GIN & trigram indexes), idempotent seeding (5 cities, 15 theaters, 47 screens across standard/compact/imax templates, 8 offline fallback movies), TMDB client & Redis-locked sync, Redis-locked 7-day show generator, pure tier/format pricing, cache-aside with namespace versioning + single-flight stampede protection + weak ETag / `304` + fail-open to Postgres, and admin CRUD with optimistic locking (`409 VERSION_CONFLICT` / `409 SHOW_OVERLAP`).
- Added `services/gateway/src/routes.d/catalog.routes.ts` (using `targetDefault: 'http://localhost:4002'`, exact `GET /api/shows/:id`), `infra/compose/20-catalog.yml`, `services/catalog-service/Dockerfile`, and ADRs `0003` and `0004`.
- Verified `pnpm format:check`, `pnpm build`, `pnpm check` (50 unit tests), `pnpm test:integration` (36 integration tests across 5 suites), all 3 `pnpm dev` scripts binding ports on Windows, `EXPLAIN ANALYZE` index plans (zero seq scans on `shows`), local & containerized catalog + admin conflict flows, and multi-arch `docker buildx build --platform linux/amd64,linux/arm64` for `catalog-service` (plus Compose builds of `auth-service` and `gateway` with `.dockerignore`).

## 2. Files created
```text
.dockerignore
docs/adr/0003-catalog-caching-strategy.md
docs/adr/0004-show-overlap-exclusion-constraint.md
infra/compose/20-catalog.yml
packages/contracts/src/catalog.test.ts
packages/contracts/src/catalog.ts
reports/phase-03-report.md
services/catalog-service/
  .env.example
  Dockerfile
  package.json
  tsconfig.json
  vitest.config.ts
  vitest.integration.config.ts
  migrations/001_init.sql
  seed/movies.fallback.json
  src/app.ts
  src/catalog.test.ts
  src/config.ts
  src/main.ts
  src/pricing.ts
  src/time.ts
  src/cache/index.ts
  src/controllers/catalog.controller.ts
  src/repositories/catalog.repository.ts
  src/routes/catalog.routes.ts
  src/scripts/generate-shows.ts
  src/scripts/migrate.ts
  src/scripts/seed.ts
  src/scripts/sync-tmdb.ts
  src/seed/layouts.ts
  src/seed/seed.ts
  src/shows/generator.ts
  src/tmdb/client.ts
  src/tmdb/mapper.ts
  src/tmdb/sync.ts
  tests/catalog.integration.test.ts
services/gateway/src/routes.d/catalog.routes.ts
```
Updated lockfile (generated via `pnpm install`):
```text
pnpm-lock.yaml
```

## 3. Files outside my ownership that I touched
Only the files explicitly granted under **Part 0 grants** in `docs/phases/phase-03.md`:
```text
.dockerignore                                  (new file)
packages/http/src/app.ts                       (added parseJson option, default true)
packages/http/src/app.test.ts                  (added parseJson: false test)
packages/redis/src/index.ts                    (added enableOfflineQueue, commandTimeout, maxRetriesPerRequest)
packages/redis/src/index.test.ts               (added pass-through unit test)
services/gateway/src/routes/types.ts           (added targetDefault?: string)
services/gateway/src/routes/registry.ts        (resolved env[target] || targetDefault)
services/gateway/src/routes/registry.test.ts   (added targetDefault unit test)
services/auth-service/package.json             (updated dev script + added concurrently devDep)
services/gateway/package.json                  (updated dev script + added concurrently devDep)
```
No other earlier-phase files were modified.

## 4. Commands run and results

### 1 & 3. `pnpm format:check`, `pnpm build`, and `pnpm check` — PASS
```text
Checking formatting...
All matched files use Prettier code style!

 Tasks:    18 successful, 18 total   (lint + typecheck + unit tests across 10 packages/services)
  Time:    13.36s
```

### 1 & 3. `pnpm test:integration` — PASS
```text
@cinebook/db:test:integration:               5 passed (5)
@cinebook/redis:test:integration:            2 passed (2)
@cinebook/auth-service:test:integration:     9 passed (9)
@cinebook/gateway:test:integration:          8 passed (8)
@cinebook/catalog-service:test:integration: 12 passed (12)  [69.55s]

 Tasks:    13 successful, 13 total
  Time:    1m28.022s
```

### 2. Windows `pnpm dev` binding check — PASS
```text
auth-service:
  [1] [2026-12-20 01:21:49.585 +0530] INFO: HTTP server listening
  [1]     service: "auth-service"
  [1]     port: 4001

catalog-service:
  [1] [2026-12-20 01:21:58.396 +0530] INFO: Skipping show generation because another replica holds the lock
  [1]     service: "catalog-service"
  [1] [2026-12-20 01:21:58.409 +0530] INFO: HTTP server listening
  [1]     service: "catalog-service"
  [1]     port: 4002

gateway:
  [1] [2026-12-20 01:22:02.242 +0530] INFO: Loaded gateway route registry
  [1]     service: "gateway"
  [1]     routeCount: 12
  [1] [2026-12-20 01:22:02.279 +0530] INFO: HTTP server listening
  [1]     service: "gateway"
  [1]     port: 8080
```
(Note: because `tsc --watch` emitted on startup, `catalog-service` restarted once mid-generation and the Redis lock prevented a duplicate run. Cleared the orphaned lock and ran `pnpm --filter @cinebook/catalog-service generate:shows`, leaving **1,883 shows across all 47 screens**.)

### 4. Local run with fallback data through gateway (`:8080`) — PASS
```text
--- 1. GET /api/cities ---
5 cities: bengaluru, chennai, delhi, hyderabad, mumbai (HTTP 200)
--- 2. GET /api/movies?city=bengaluru ---
count=8, first=Monsoon Protocol, source=FALLBACK
--- 3. GET /api/movies/01a28fdc-6204-74d3-b9e8-ae139996b9ab ---
title=Monsoon Protocol, runtimeMin=142, version=1, genres=Thriller,Sci-Fi
--- 4. GET /api/movies/01a28fdc-6204-74d3-b9e8-ae139996b9ab/shows?city=bengaluru&date=2026-12-21 ---
theaters=3, firstTheater=Indiranagar Pulse, firstShowCount=1
--- 5. GET /api/shows/01a28fdc-6653-7e46-a2d7-2fb8552b8f81 (first call -> MISS) ---
HTTP/1.1 200 OK
x-cache: MISS
etag: W/"e8046bd56b7ebeca2525"
cache-control: public, max-age=60, stale-while-revalidate=300
{"id":"01a28fdc-6653-7e46-a2d7-2fb8552b8f81","version":1,"tiers":[{"name":"CLASSIC","rows":["A","B","C","D"],"pricePaise":20000},{"name":"PRIME","rows":["E","F","G","H","I","J"],"pricePaise":32000},{"name":"RECLINER","rows":["K","L"],"pricePaise":55000}],"screen":"Screen 3","capacity":214,"format":"2D"}
--- 6. GET /api/shows/01a28fdc-6653-7e46-a2d7-2fb8552b8f81 (second call -> HIT) ---
HTTP/1.1 200 OK
x-cache: HIT
etag: W/"e8046bd56b7ebeca2525"
--- 7. If-None-Match: W/"e8046bd56b7ebeca2525" ---
Status: 304 Not Modified
```
(Note: `If-None-Match` was verified with `Invoke-WebRequest` because PowerShell 5.1 strips quotes inside `W/"..."` when forwarding arguments to `curl.exe`.)

### 5. `TMDB_READ_TOKEN` sync — SKIPPED (no token provided)
`services/catalog-service/.env` did not exist before this phase, so no `TMDB_READ_TOKEN` was configured. Fallback mode loaded all 8 fictional movies from `seed/movies.fallback.json`.

### 6. Admin flow through gateway — PASS
```text
Admin logged in: role=ADMIN
PATCH /api/admin/shows/01a28fdc-6653-7e46-a2d7-2fb8552b8f81 (version: 999) -> HTTP 409 VERSION_CONFLICT
PATCH /api/admin/shows/01a28fdc-6653-7e46-a2d7-2fb8552b8f81 (version: 1)   -> HTTP 200 (version: 2)
POST  /api/admin/shows (overlapping startsAt)                             -> HTTP 409 SHOW_OVERLAP
```

### 7. `EXPLAIN ANALYZE` plans (1,883 shows, 47 screens, 15 theaters, 5 cities, 8 movies) — PASS
All three hot queries use indexes on `shows` (zero seq scans on `shows`):

**Query 1 — Movie list by city (`bengaluru`):**
```text
->  Bitmap Heap Scan on shows s  (cost=8.28..26.50 rows=235 width=32) (actual time=0.113..0.113 rows=1 loops=8)
      Recheck Cond: ((m.id = movie_id) AND (starts_at >= now()) AND (starts_at < (now() + '7 days'::interval)))
      Filter: (status = 'SCHEDULED'::text)
      ->  Bitmap Index Scan on idx_shows_movie_starts_at  (cost=0.00..8.22 rows=235 width=0) (actual time=0.101..0.101 rows=236 loops=8)
            Index Cond: ((movie_id = m.id) AND (starts_at >= now()) AND (starts_at < (now() + '7 days'::interval)))
Planning Time: 5.078 ms
Execution Time: 1.835 ms
```

**Query 2 — Shows for a movie in a city on a date (IST day bounds):**
```text
->  Index Scan using idx_shows_screen_starts_at on shows s  (cost=0.28..4.00 rows=1 width=43) (actual time=0.015..0.021 rows=1 loops=10)
      Index Cond: ((screen_id = sc.id) AND (starts_at >= '2026-12-20 18:30:00+00'::timestamp with time zone) AND (starts_at < '2026-12-21 18:30:00+00'::timestamp with time zone))
      Filter: ((movie_id = '01a28fdc-6204-74d3-b9e8-ae139996b9ab'::uuid) AND (status = 'SCHEDULED'::text))
      Rows Removed by Filter: 5
Planning Time: 0.798 ms
Execution Time: 0.547 ms
```

**Query 3 — Show by ID:**
```text
->  Index Scan using shows_pkey on shows s  (cost=0.28..8.29 rows=1 width=56) (actual time=0.100..0.129 rows=1 loops=1)
      Index Cond: (id = '01a28fdc-6653-7e46-a2d7-2fb8552b8f81'::uuid)
->  Index Scan using theaters_pkey on theaters t  (cost=0.14..0.41 rows=1 width=50) (actual time=0.012..0.012 rows=1 loops=1)
      Index Cond: (id = sc.theater_id)
Planning Time: 0.974 ms
Execution Time: 0.293 ms
```

### 8. Multi-arch Docker build + `.dockerignore` verification — PASS
- `docker buildx build --platform linux/amd64,linux/arm64 -f services/catalog-service/Dockerfile -t cinebook/catalog-service:test .` → exit `0` (6m26s)
- `auth-service` and `gateway` rebuilt cleanly via `COMPOSE_PROFILES=app ./scripts/dev.sh up --build` with the new `.dockerignore` (`transferring context: 165B` instead of copying host `node_modules`).

### 9. `COMPOSE_PROFILES=app ./scripts/dev.sh up --build && ./scripts/wait-for-healthy.sh` + containerized Acceptance 4 — PASS
```text
All containers are healthy.
cinebook-auth-service-1      Up 17 seconds (healthy)   4001/tcp
cinebook-catalog-service-1   Up 17 seconds (healthy)   4002/tcp
cinebook-gateway-1           Up 11 seconds (healthy)   0.0.0.0:8080->8080/tcp
cinebook-postgres-1          Up 9 minutes (healthy)    0.0.0.0:5434->5432/tcp
cinebook-redis-1             Up 9 minutes (healthy)    0.0.0.0:6380->6379/tcp
```
Containerized flow: `/api/cities` 200, `/api/movies?city=bengaluru` 8 fallback movies, `/api/movies/:id` 200, `/api/movies/:id/shows` 3 theaters, `/api/shows/:id` `x-cache: MISS` → `x-cache: HIT`, `If-None-Match` → `304 Not Modified`.

### 10. `COMPOSE_PROFILES=app ./scripts/dev.sh down` and `git status --porcelain` — PASS
All 5 containers and the `cinebook` network stopped and removed cleanly.
```text
 M packages/http/src/app.test.ts
 M packages/http/src/app.ts
 M packages/redis/src/index.test.ts
 M packages/redis/src/index.ts
 M pnpm-lock.yaml
 M services/auth-service/package.json
 M services/gateway/package.json
 M services/gateway/src/routes/registry.test.ts
 M services/gateway/src/routes/registry.ts
 M services/gateway/src/routes/types.ts
?? .dockerignore
?? docs/adr/0003-catalog-caching-strategy.md
?? docs/adr/0004-show-overlap-exclusion-constraint.md
?? docs/phases/phase-03.md
?? infra/compose/20-catalog.yml
?? packages/contracts/src/catalog.test.ts
?? packages/contracts/src/catalog.ts
?? services/catalog-service/
?? services/gateway/src/routes.d/catalog.routes.ts
```

## 5. Tests

| Package / Service | Unit Passed / Failed / Skipped | Integration Passed / Failed / Skipped |
| --- | --- | --- |
| `@cinebook/config` | 4 / 0 / 0 | N/A |
| `@cinebook/contracts` | 12 / 0 / 0 | N/A |
| `@cinebook/logger` | 3 / 0 / 0 | N/A |
| `@cinebook/http` | 8 / 0 / 0 | N/A |
| `@cinebook/db` | 2 / 0 / 0 | 5 / 0 / 0 |
| `@cinebook/redis` | 3 / 0 / 0 | 2 / 0 / 0 |
| `@cinebook/testing` | 1 / 0 / 0 | N/A |
| `@cinebook/auth-service` | 4 / 0 / 0 | 9 / 0 / 0 |
| `@cinebook/gateway` | 8 / 0 / 0 | 8 / 0 / 0 |
| `@cinebook/catalog-service` | 5 / 0 / 0 | 12 / 0 / 0 |
| **Total** | **50 / 0 / 0** | **36 / 0 / 0** |

Key Phase 03 tests:
- `@cinebook/contracts/catalog`: `ScreenLayout` valid, duplicate rows, out-of-range aisles, exact single-tier row coverage, invalid/out-of-bounds blocked seats.
- `@cinebook/http`: `parseJson: false` skips `express.json()` body parsing.
- `@cinebook/redis`: `enableOfflineQueue`, `commandTimeout`, and `maxRetriesPerRequest` option pass-through.
- `@cinebook/gateway`: `targetDefault` resolution and env-var override precedence.
- `@cinebook/catalog-service` unit: tier/format pricing rounding to whole rupees, layout capacity, deterministic slot generation (no overlap, 20-min gap, `<= 23:30 IST`, IMAX format), cache key normalization, TMDB certification + official trailer extraction + missing runtime skip.
- `@cinebook/catalog-service` integration (12 tests covering all 13 requirements): idempotent seed, 7-day generator zero overlaps + idempotent rerun, `23P01` exclusion constraint + `409 SHOW_OVERLAP`, keyset pagination uniqueness, IST city/date filtering, cache `MISS` → `HIT` → admin PATCH invalidation `MISS`, weak ETag `304`, **50-way concurrent cache stampede (DB loader called once)**, **optimistic locking race (one 200, one `409 VERSION_CONFLICT`)**, mocked TMDB `429 Retry-After: 1` retry + idempotent upsert + concurrent sync lock (exactly one executes), fallback 8 movies + show generation, and **Redis stopped fail-open (200 from Postgres)**.

## 6. Deviations from the spec or phase file
- **`cinebook_cleanup_end(ts timestamptz)` immutable SQL wrapper:** PostgreSQL rejects `ends_at + interval '20 minutes'` directly inside an `EXCLUDE USING gist` index expression because `timestamptz_pl_interval` is marked `STABLE`. Wrapping `SELECT ts + interval '20 minutes'` in an `IMMUTABLE STRICT PARALLEL SAFE` SQL function preserves the exact `shows` schema and 20-minute cleaning gap constraint on both raw SQL inserts and admin API writes.
- **Added `concurrently` devDependency:** required for the parallel `tsc --watch` + `node --watch` dev scripts specified in Part 0.5.
- **Fallback movies use deterministic negative `tmdb_id` values (`-1..-8`):** guarantees 100% idempotent `ON CONFLICT (tmdb_id)` upserts without adding an extra slug column to `movies`.
- **Trigram search fallback (`m.title % $q OR m.title ILIKE '%' || $q || '%'`):** uses the GIN trigram index while ensuring short partial searches (like `"neo"`) still match `"Neon Kites"`.
- **No `TMDB_READ_TOKEN` present locally:** verified TMDB sync end-to-end against a local fake HTTP server in integration tests and ran local/container smoke tests in fallback mode.

## 7. Requested changes to earlier phases
- **`services/auth-service/Dockerfile` and `services/gateway/Dockerfile` (Phase 02):** optional cleanup — now that `.dockerignore` exists at repo root, those Dockerfiles could switch back to `COPY packages ./packages` if desired.
- **`services/gateway` (Phase 02):** can optionally use the new `parseJson: false` option on `@cinebook/http`'s `createApp()` and the new `enableOfflineQueue: false, commandTimeout: 250` options on `@cinebook/redis`'s `createRedis()` in a future cleanup.

## 8. Open questions / risks
- **Initial `dev` restart race on `catalog-service`:** `tsc --watch` re-emits `dist/` right after startup, causing `node --watch` to restart once mid-generation. The Redis lock correctly prevented overlap, though `tsc-watch --onSuccess` would avoid leaving a short-lived lock behind when killed mid-run.
- **Local `movies` / `screens` / `theaters` / `cities` seq scans in `EXPLAIN ANALYZE`:** expected on tiny tables (5 cities, 8 movies, 15 theaters, 47 screens — each fits in 1 heap page). `shows` (1,883 rows) uses indexes on all three queries (`idx_shows_movie_starts_at`, `idx_shows_screen_starts_at`, `shows_pkey`).
- **TMDB live token:** whenever you add `TMDB_READ_TOKEN` to `services/catalog-service/.env`, run `pnpm --filter @cinebook/catalog-service sync:tmdb` and `generate:shows` (or start with `SYNC_ON_START=true`).

## 9. How to run what this phase built
```bash
# 1. Create local env file (optional: add TMDB_READ_TOKEN for live movies)
cp services/catalog-service/.env.example services/catalog-service/.env

# 2. Check formatting, build, lint, typecheck, unit & integration tests
pnpm format:check
pnpm build
pnpm check
pnpm test:integration

# 3. Run full stack in Docker Compose (from Git Bash on Windows)
COMPOSE_PROFILES=app ./scripts/dev.sh up --build
./scripts/wait-for-healthy.sh

# 4. Smoke-test catalog endpoints via the gateway (http://localhost:8080)
curl -sS http://localhost:8080/api/cities
curl -sS "http://localhost:8080/api/movies?city=bengaluru"

# 5. Optional: run standalone CLI scripts locally
pnpm --filter @cinebook/catalog-service seed
pnpm --filter @cinebook/catalog-service sync:tmdb
pnpm --filter @cinebook/catalog-service generate:shows

# 6. Tear down cleanly
COMPOSE_PROFILES=app ./scripts/dev.sh down
```
