# Phase 03 — Catalog service (movies, theaters, shows) + Phase 02 follow-ups

> Read `docs/spec/00-project-spec.md` fully first. Follow its conventions and
> THE OWNERSHIP RULE (section 4). Reuse the shared packages and copy the service
> layout, Dockerfile pattern and test style from `services/auth-service`.

## Goal
1. **Part 0:** apply the follow-ups requested in the Phase 02 report (explicitly granted below).
2. **catalog-service:** cities, theaters, screens with seat layouts, movies synced
   from TMDB (with an offline fallback), auto-generated shows for the next 7 days,
   public read APIs with Redis caching and ETags, and admin CRUD with optimistic locking.
3. Database-level guarantees: two shows can **never** overlap on the same screen
   (exclusion constraint), and fast filtering/search via the right indexes.

## Files this phase OWNS
```
/services/catalog-service/**
/packages/contracts/src/catalog.ts
/packages/contracts/src/catalog.test.ts
/services/gateway/src/routes.d/catalog.routes.ts
/infra/compose/20-catalog.yml
/docs/adr/0003-catalog-caching-strategy.md
/docs/adr/0004-show-overlap-exclusion-constraint.md
/reports/phase-03-report.md
/pnpm-lock.yaml                         (through pnpm only)
```

### Part 0 grants (ONLY these earlier-phase edits are allowed, and only as described)
```
/.dockerignore                                   (new file)
/packages/http/src/app.ts  (+ its test)          add parseJson option
/packages/redis/src/index.ts  (+ its test)       add client options
/services/gateway/src/routes/types.ts            add targetDefault
/services/gateway/src/routes/registry.ts (+ test) support targetDefault
/services/auth-service/package.json              fix the dev script only
/services/gateway/package.json                   fix the dev script only
```

---

## Part 0 — Phase 02 follow-ups
1. **`.dockerignore`** at the repo root: `**/node_modules`, `**/dist`, `**/coverage`,
   `**/.turbo`, `.git`, `**/.env`, `**/.env.*`, `!**/.env.example`, `docs/design`,
   `reports`, `load-tests/results`. Do not change the existing Dockerfiles; just confirm
   they still build.
2. **`@cinebook/http` `createApp`:** add `parseJson?: boolean` (default `true`). When
   `false`, skip `express.json()`. Backwards compatible; add one test. (The gateway
   keeps its own app for now; do not refactor it.)
3. **`@cinebook/redis` `createRedis`:** accept optional `enableOfflineQueue?: boolean`,
   `commandTimeout?: number`, `maxRetriesPerRequest?: number | null`, passed through to
   ioredis. Defaults unchanged. Add a unit test for the pass-through.
4. **Gateway `targetDefault`:** add an optional `targetDefault?: string` to `RouteDef`.
   The registry resolves the base URL as `process.env[target] ?? targetDefault`, and still
   fails at startup when both are missing. Add a unit test. This means **later phases
   never need to edit the gateway's `.env.example`**: route files carry a localhost
   default, and Compose files override the env var for in-network URLs.
5. **Windows dev scripts:** `tsx watch` hung on this Windows host. Change the `dev`
   script of auth-service and gateway to
   `tsc -p tsconfig.json --watch --preserveWatchOutput` running in parallel with
   `node --watch --env-file-if-exists=.env dist/main.js` (use `concurrently` as a
   devDependency, or `tsc-watch` with `--onSuccess`). Use the same pattern for
   catalog-service, and **confirm `pnpm --filter <svc> dev` binds its port on this host**.

---

## Part A — catalog-service (port 4002, DB `cinebook_catalog`)

### Config (`.env.example`)
`PORT=4002`, `DATABASE_URL`, `REDIS_URL`, `INTERNAL_TOKEN`, `TMDB_READ_TOKEN=` (optional;
the TMDB "API Read Access Token" used as a Bearer token), `TMDB_REGION=IN`,
`TMDB_IMAGE_BASE=https://image.tmdb.org/t/p`, `SYNC_ON_START=true`,
`SHOW_DAYS_AHEAD=7`, `CACHE_TTL_SEC=300`, `LOG_LEVEL`.

### Migrations
```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

cities(id uuid PK, slug text UNIQUE, name text, state text)
movies(id uuid PK, tmdb_id int UNIQUE, title text NOT NULL, overview text,
       runtime_min int NOT NULL CHECK (runtime_min BETWEEN 30 AND 300),
       release_date date, certification text, languages text[] NOT NULL DEFAULT '{}',
       genres text[] NOT NULL DEFAULT '{}', poster_path text, backdrop_path text,
       rating numeric(3,1), popularity numeric, trailer_youtube_key text,
       status text NOT NULL CHECK (status IN ('NOW_SHOWING','UPCOMING','ARCHIVED')),
       source text NOT NULL CHECK (source IN ('TMDB','FALLBACK','ADMIN')),
       version int NOT NULL DEFAULT 1, created_at, updated_at)
theaters(id uuid PK, city_id uuid REFERENCES cities, slug text UNIQUE, name text,
         address text, amenities text[] NOT NULL DEFAULT '{}', version int, created_at, updated_at)
screens(id uuid PK, theater_id uuid REFERENCES theaters, name text,
        layout jsonb NOT NULL, capacity int NOT NULL, version int, created_at, updated_at,
        UNIQUE (theater_id, name))
shows(id uuid PK, movie_id uuid REFERENCES movies, screen_id uuid REFERENCES screens,
      starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
      format text CHECK (format IN ('2D','3D','IMAX','4DX')), language text NOT NULL,
      status text NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED','CANCELLED')),
      version int NOT NULL DEFAULT 1, created_at, updated_at,
      CHECK (ends_at > starts_at),
      CONSTRAINT no_overlap EXCLUDE USING gist (
        screen_id WITH =,
        tstzrange(starts_at, ends_at + interval '20 minutes') WITH &&
      ) WHERE (status = 'SCHEDULED'))
```
Indexes: `movies(status, popularity DESC, id)`, GIN on `movies(genres)`, GIN trigram on
`movies(title gin_trgm_ops)`, `theaters(city_id)`, `shows(movie_id, starts_at)`,
`shows(screen_id, starts_at)`. Include an `EXPLAIN ANALYZE` of the three hottest queries
(movie list by city, shows for a movie in a city on a date, show by id) in the report.

**Seat layout JSON** must match spec section 6 and be validated with Zod
(`ScreenLayout` in contracts). `capacity` = seat count minus blocked seats, computed
in code when a screen is created or updated.

### Seed data (idempotent, keyed by slug or tmdb_id; safe to run many times)
- `pnpm --filter @cinebook/catalog-service seed`:
  - Cities: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai.
  - 3–4 theaters per city with realistic names and amenities (Recliners, Dolby Atmos,
    Food & beverage, Parking, Wheelchair access).
  - Screens built from 3 layout templates: **standard** (A–L × 18, aisles after 4 and 14,
    CLASSIC A–D ₹200, PRIME E–J ₹320, RECLINER K–L ₹550, exactly like the design),
    **compact** (A–H × 14), **imax** (A–N × 22). Each theater has 3–5 screens; at least
    one screen per city is IMAX-capable.
- **Fallback movies:** `seed/movies.fallback.json` with the 8 fictional movies from the
  design (Monsoon Protocol, Neon Kites, The Last Projectionist, Orbit 9, Paper Tigers,
  Halfway Station, Salt & Static, Midnight Rickshaw), `source = 'FALLBACK'`, no poster paths.
  Loaded only when `TMDB_READ_TOKEN` is empty, so the app and tests work offline.

### TMDB sync
- `src/tmdb/client.ts`: `fetch` with Bearer token, 5 s timeout, retry on 429/5xx with
  backoff that respects `Retry-After`, max 3 tries.
- `src/tmdb/sync.ts`:
  - Fetch `movie/now_playing` and `movie/upcoming` (`region=IN`, pages 1–2).
  - For each movie, fetch `movie/{id}?append_to_response=videos,release_dates`.
    Take the certification from the `IN` release date when present; take the YouTube
    `Trailer` key; skip movies with no runtime.
  - Upsert by `tmdb_id` (`ON CONFLICT … DO UPDATE`); mark movies no longer listed as `ARCHIVED`.
  - Concurrency limit of 4 detail requests at a time.
- Runs via `pnpm --filter @cinebook/catalog-service sync:tmdb`, on startup when
  `SYNC_ON_START=true`, and every 24 h in-process.
- **Only one replica runs it at a time:** a Redis lock (`SET lock:tmdb-sync <id> NX EX 600`,
  released with compare-and-delete). Other replicas skip and log.

### Show generator
- `src/shows/generator.ts`, run by `pnpm … generate:shows`, after every sync, and daily (same Redis-lock pattern).
- For each screen and each day up to `SHOW_DAYS_AHEAD`: slots from 09:00 to 23:30
  Asia/Kolkata; `ends_at = starts_at + runtime + 15 min` (ads); the next slot starts after
  the 20-minute cleaning gap. Pick NOW_SHOWING movies weighted by popularity; IMAX screens
  get IMAX format for the top 3 movies; language from the movie's languages.
- Idempotent: skip a (screen, day) that already has shows. Insert in batches; if an insert
  hits the exclusion constraint (`23P01`), skip that slot and continue.

### Pricing (computed, returned in show responses)
Tier base price × format multiplier (2D 1.0, 3D 1.2, IMAX 1.5, 4DX 1.8), rounded to whole
rupees, in paise. Implement as a pure, unit-tested function in `src/pricing.ts`.
Booking (Phase 5) uses `/internal/shows/:id` as the authoritative price source.

### Endpoints (service paths; the gateway rewrites `/api` → ``)
| Method | Path | Notes |
|---|---|---|
| GET | `/cities` | cached |
| GET | `/movies?city=&genre=&q=&status=NOW_SHOWING&cursor=&limit=20` | keyset pagination on (popularity DESC, id); `city` filters to movies with shows in that city in the next 7 days; `q` uses trigram similarity |
| GET | `/movies/:id` | full details, poster/backdrop as full URLs (`w500` / `w1280`), trailer key |
| GET | `/movies/:id/shows?city=&date=YYYY-MM-DD` | `[{ theater: {id,name,address,amenities}, shows: [{ id, startsAt, format, language, screenName }] }]`, sorted by theater name then time |
| GET | `/shows/:id` | show + movie summary + theater + screen layout + tier prices (paise) |
| GET | `/internal/shows/:id` | internal token; same as above plus `status` and `layoutVersion` (= screen.version) |
| POST/PATCH/DELETE | `/admin/movies`, `/admin/theaters`, `/admin/screens`, `/admin/shows` (+ `/:id`) | admin role (via `trustInternal` + `requireRole('ADMIN')`); PATCH and DELETE need `version` in the body → `UPDATE … WHERE id = $1 AND version = $2`, 0 rows → 409 `VERSION_CONFLICT`; an overlapping show → 409 `SHOW_OVERLAP`; DELETE of a show = set status CANCELLED |

Availability ("filling fast") is **not** part of this phase; booking adds it later.

### Caching (`src/cache/`)
- **Cache-aside** in Redis for every public GET, key
  `cache:v1:<ns>:<nsVersion>:<sha1(normalized query)>`, TTL `CACHE_TTL_SEC` ± 10 % jitter.
- **Invalidation by namespace version:** every admin write does `INCR cache:ns:<ns>`
  (namespaces: `movies`, `shows`, `theaters`, `cities`), so old keys simply stop being read
  and expire on their own. No `KEYS`/`SCAN` deletes.
- **Stampede protection (single-flight):** on a miss, take `SET lock:<key> NX PX 3000`.
  The winner loads from the DB and fills the cache; the others poll the cache every
  50 ms for up to 1 s, then fall back to the DB.
- **Redis down → serve from the DB** (log a warning, never fail the request).
- Response headers: `X-Cache: HIT|MISS`, a weak `ETag` (hash of the body),
  `Cache-Control: public, max-age=60, stale-while-revalidate=300`. `If-None-Match` → 304.

### Contracts — `packages/contracts/src/catalog.ts`
Zod schemas and types: `ScreenLayout`, `Tier`, `City`, `MovieSummary`, `MovieDetail`,
`TheaterShows`, `ShowDetail` (with `tiers: { name, rows, pricePaise }[]`),
`MovieListQuery`, `AdminMovieInput`, `AdminShowInput`, and so on. Unit tests for layout
validation (rows unique, aisles in range, every row in exactly one tier, blocked seats exist).

### Gateway route file — `services/gateway/src/routes.d/catalog.routes.ts`
`target: 'SERVICE_CATALOG_URL'`, `targetDefault: 'http://localhost:4002'`, rewrite `/api` → ``:
- `GET /api/cities`, `GET /api/movies` (prefix) → `public`
- `GET /api/shows/:id` → `public`, **exact path, not prefix** (Phase 5 adds `/api/shows/:id/seats` for booking)
- `/api/admin/movies`, `/api/admin/theaters`, `/api/admin/screens`, `/api/admin/shows` (prefix, any method) → `admin`

### Compose — `infra/compose/20-catalog.yml`
`catalog-service` under `profiles: ["app"]`, same pattern as Phase 02, plus a `gateway:`
entry that only adds `environment: { SERVICE_CATALOG_URL: http://catalog-service:4002 }`
and `depends_on` catalog-service (Compose merges this into the existing gateway service).
Pass `TMDB_READ_TOKEN` through from the developer's env if set.

---

## Part B — Tests
**Unit:** pricing; layout capacity; slot generation for one screen and day (no overlap,
cleaning gaps respected, last show starts ≤ 23:30); cache key normalization (same query,
different param order → same key); TMDB mapping (certification and trailer extraction).

**Integration (Testcontainers Postgres + Redis):**
1. Seed twice → identical row counts (idempotent).
2. Generator for 7 days → zero overlapping shows per screen (verify with SQL), and running it again adds nothing.
3. Inserting an overlapping show directly → the exclusion constraint rejects it; through the admin API → 409 `SHOW_OVERLAP`.
4. `/movies` keyset pagination: walking all pages returns every movie exactly once, in stable order.
5. `/movies/:id/shows?city&date` returns only that city's theaters and that date (Asia/Kolkata day boundaries).
6. Cache: first call `X-Cache: MISS`, second `HIT`; after an admin PATCH the next call is a `MISS` with new data.
7. ETag: repeating the request with `If-None-Match` → 304.
8. **Stampede:** 50 concurrent cold requests for the same key → the DB loader runs once (count with a spy or `pg_stat_statements`-free counter in the repository).
9. **Optimistic locking race:** two concurrent PATCHes with the same `version` → one 200, one 409 `VERSION_CONFLICT`.
10. Redis stopped → `/movies` still returns 200 from the DB.
11. **TMDB sync** with a mocked TMDB (undici `MockAgent` or a local fake HTTP server): upserts movies; a second run updates without duplicating; a 429 with `Retry-After: 1` is retried and succeeds.
12. **Sync lock:** two sync runs started at the same time → exactly one executes.
13. Fallback: with no token, startup loads the 8 fallback movies and generates shows.

---

## Part C — ADRs
- `0003-catalog-caching-strategy.md`: cache-aside vs. write-through, namespace versioning
  vs. key deletion, single-flight against stampedes, fail-open to the DB, and why HTTP ETags too.
- `0004-show-overlap-exclusion-constraint.md`: why the guarantee lives in Postgres
  (`EXCLUDE USING gist`) instead of only in app code, with the race it prevents
  (two admins scheduling the same screen at the same time).

---

## Acceptance criteria (run every one; paste results in the report)
1. Part 0: `pnpm check` and `pnpm test:integration` pass for **all** packages (the earlier
   phases' tests must still pass after the Part 0 edits).
2. `pnpm --filter @cinebook/auth-service dev`, `… gateway dev` and `… catalog-service dev`
   each bind their port on this Windows host (paste the "listening" log lines).
3. `pnpm format:check`, `pnpm check`, `pnpm test:integration` all pass.
4. Local run with **fallback data** (no TMDB token), through the gateway on `:8080`, using curl:
   `/api/cities`, `/api/movies?city=bengaluru`, `/api/movies/:id`,
   `/api/movies/:id/shows?city=bengaluru&date=<tomorrow>`, `/api/shows/:id` (show the tier
   prices), the same request again showing `X-Cache: HIT`, and an `If-None-Match` → 304.
5. If the human has put a `TMDB_READ_TOKEN` in `services/catalog-service/.env`: run
   `sync:tmdb` and paste the number of movies synced plus 3 example titles. If not, say so.
6. Admin flow through the gateway: log in as the seeded admin, PATCH a show with a stale
   `version` → 409, with the correct version → 200, then create an overlapping show → 409 `SHOW_OVERLAP`.
7. The three `EXPLAIN ANALYZE` plans pasted, each using an index (no seq scan on shows).
8. `docker buildx build --platform linux/amd64,linux/arm64` for catalog-service succeeds,
   and auth-service and gateway still build with the new `.dockerignore`.
9. `COMPOSE_PROFILES=app ./scripts/dev.sh up && ./scripts/wait-for-healthy.sh` → 5 healthy
   containers; repeat check 4 against them.
10. `./scripts/dev.sh down`; `git status --porcelain` shows only files owned or granted in this phase.

## Report
Write `reports/phase-03-report.md` using the spec's section 12 template. In section 3,
list every Part 0 file you touched (expected; they are granted) and confirm nothing else.
