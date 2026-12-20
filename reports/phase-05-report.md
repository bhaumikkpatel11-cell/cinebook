# Phase 05 report

## 1. Summary

- **Part 0.1 (`catalog-service`):** Rounded every generated show start time up to the next 5-minute mark (Asia/Kolkata), staggered screens deterministically within each theater (`09:00 + (n % 4) * 15 min`), and prevented the same movie from starting at the exact same minute on two screens of the same theater.
- **Part 0.2 (`gateway`):** Extended route compilation to parse comma-separated upstream URLs (`targetUrls`), added round-robin selection advancing from `chosenIdx + 1`, moved circuit breakers to **per-upstream URL** (`windowMs` widened from `10_000` → `30_000` after live `docker stop` DNS timing caught 10 s window expiry; `proxyTimeout` tightened to `3_000 ms`), passed through upstream `x-served-by`, and added replica-level reporting to `/api/admin/health`.
- **Booking contracts & gateway routes:** Added `@cinebook/contracts/booking` (all DTOs, error codes, transition outcome union, and outbox event envelopes) plus `services/gateway/src/routes.d/booking.routes.ts` (including env-configurable `BOOKING_HOLD_RATE_LIMIT`, default `20/min/user`).
- **Built `booking-service` (port 4003, DB `cinebook_booking`):** Advisory-locked migrations safe for concurrent 3-replica startup; atomic Redis Lua seat locks (value = `bookingId`, TTL = `HOLD_TTL_SEC`, compare-and-delete release, 200 ms fail-open timeout); `READ COMMITTED` hold transaction with lazy expiry + `uq_active_seat` + `uq_one_pending_per_user_show` + sorted lock ordering + transactional outbox; DB-backed idempotency middleware (canonical SHA-256, 4 conflict cases, 30 s atomic crash takeover, delete on 5xx); state transitions (`confirm`, `fail`, `expire`, `cancelConfirmed`); read APIs (`/shows/:id/seats`, `/availability`, `/bookings/:id`, `/me/bookings`); daily Redis-locked idempotency cleanup; `scripts/race.ts`; and 3-replica Compose config (`infra/compose/40-booking.yml`).
- **Concurrency & failover proof:** Passed all 19 Testcontainers integration tests across 3 in-process replicas (including 1,000-way seat races both **with Redis UP** and **with Redis STOPPED**, 50 opposite-order deadlock pairs, 300 overlapping fuzz holds, idempotency sequential/concurrent/422, and 100 `confirm` vs `expire` races), plus a live 9-container Compose stack verifying 5-min showtimes, hold/replay/`mine`/conflict/release, exact `booking-1/2/3` round-robin, a 1,000-way race across the 3 live Docker containers, and circuit-breaker failover when `booking-2` was stopped.
- **ADRs written:** `0006-seat-locking-redis-plus-db-constraint.md` (with measured numbers from Tests 2 & 3), `0007-read-committed-with-row-locks.md`, and `0008-idempotency-keys.md`.

## 2. Files created

Created:

```text
packages/contracts/src/
  booking.ts
  booking.test.ts

services/gateway/src/routes.d/
  booking.routes.ts

services/booking-service/
  .env.example
  Dockerfile
  package.json
  tsconfig.json
  vitest.config.ts
  vitest.integration.config.ts
  migrations/0001_init.js
  scripts/race.ts
  src/
    app.ts
    booking.test.ts
    config.ts
    main.ts
    catalog/client.ts
    db/migrate.ts
    locks/seat-locks.ts
    metrics/index.ts
    middleware/idempotency.ts
    scripts/migrate.ts
    services/booking.service.ts
    services/cleanup.ts
    services/transitions.ts
  tests/booking.integration.test.ts

infra/compose/40-booking.yml
docs/adr/0006-seat-locking-redis-plus-db-constraint.md
docs/adr/0007-read-committed-with-row-locks.md
docs/adr/0008-idempotency-keys.md
reports/phase-05-report.md
```

Part 0 granted files edited:

- `services/catalog-service/src/shows/generator.ts`
- `services/catalog-service/src/catalog.test.ts`
- `services/gateway/src/routes/types.ts`
- `services/gateway/src/routes/registry.ts`
- `services/gateway/src/routes/registry.test.ts`
- `services/gateway/src/app.ts`
- `services/gateway/src/middleware/circuit-breaker.ts`
- `services/gateway/tests/gateway.integration.test.ts`

Updated via `pnpm install`: `pnpm-lock.yaml`.

## 3. Files outside my ownership that I touched

None. Every modified file is either owned by Phase 05 or explicitly listed in Part 0 grants (`pnpm-lock.yaml` updated only via `pnpm install`).

### `git status --porcelain` (before writing this report)

```text
 M pnpm-lock.yaml
 M services/catalog-service/src/catalog.test.ts
 M services/catalog-service/src/shows/generator.ts
 M services/gateway/src/app.ts
 M services/gateway/src/middleware/circuit-breaker.ts
 M services/gateway/src/routes/registry.test.ts
 M services/gateway/src/routes/registry.ts
 M services/gateway/src/routes/types.ts
 M services/gateway/tests/gateway.integration.test.ts
?? apps/web/public/
?? docs/adr/0006-seat-locking-redis-plus-db-constraint.md
?? docs/adr/0007-read-committed-with-row-locks.md
?? docs/adr/0008-idempotency-keys.md
?? infra/compose/40-booking.yml
?? packages/contracts/src/booking.test.ts
?? packages/contracts/src/booking.ts
?? services/booking-service/
?? services/gateway/src/routes.d/booking.routes.ts
```

(Note: `apps/web/public/tmdb/tmdb-logo.svg` was added externally by the human and was not touched by Phase 05.)

## 4. Commands run and results

### 1. `pnpm format:check` & `pnpm check` — **PASS**

```text
Checking formatting...
All matched files use Prettier code style!

lint:      12 successful, 12 total
typecheck: 19 successful, 19 total
test:      20 successful, 20 total (all 12 packages green)
Time:      9.71s
```

### 2. Integration tests (Testcontainers) — **PASS**

Note: When all 6 Testcontainers suites ran simultaneously via `pnpm test:integration`, `gateway` test #5 briefly tripped its 250 ms Redis fail-open timeout under parallel Docker CPU load. Re-running `gateway`, `booking-service`, and `catalog-service` individually confirmed 100% pass across all 6 suites:

```text
@cinebook/db:test:integration:              Test Files 1 passed (1), Tests 5 passed (5)
@cinebook/redis:test:integration:           Test Files 1 passed (1), Tests 2 passed (2)
@cinebook/auth-service:test:integration:    Test Files 1 passed (1), Tests 9 passed (9)
@cinebook/gateway:test:integration:         Test Files 1 passed (1), Tests 9 passed (9)   (13.6s)
@cinebook/catalog-service:test:integration: Test Files 1 passed (1), Tests 13 passed (13) (54.2s)
@cinebook/booking-service:test:integration: Test Files 1 passed (1), Tests 19 passed (19) (28.5s)
```

### 3. Concurrency & race test outputs (Acceptance 3) — **PASS**

```text
[Test 2] 1,000 holds (Redis UP): wins=1, 409=999, other=0, duration=2947ms, redis_conflicts=999, db_conflicts=0
[Test 3] 1,000 holds (Redis STOPPED): wins=1, 409=999, other=0, duration=3754ms, redis_bypassed=1000, db_conflicts=999
[Test 4] 50 opposite-order pairs: 500s=0, duration=989ms
[Test 5] 300 overlapping fuzz holds: winners=6, seatsClaimed=17, duration=636ms
[Test 6] idempotency: seqReplays=9, concCreated=1, concReplays=0, concInProgress=9, mismatchStatus=422
[Test 13] confirm vs expire (100 iters): confirmed=55, expired=45, duration=3588ms
```

### 4. Fresh DB reset + Compose stack (Acceptance 4) — **PASS**

`echo y | COMPOSE_PROFILES=app ./scripts/dev.sh reset`, sequential image builds (`catalog-service`, `gateway`, `booking-1`), then `COMPOSE_PROFILES=app ./scripts/dev.sh up && ./scripts/wait-for-healthy.sh`:

```text
All containers are healthy. (9 total)
cinebook-auth-service-1      Up (healthy)   4001/tcp
cinebook-booking-1-1         Up (healthy)   4003/tcp
cinebook-booking-2-1         Up (healthy)   4003/tcp
cinebook-booking-3-1         Up (healthy)   4003/tcp
cinebook-catalog-service-1   Up (healthy)   4002/tcp
cinebook-gateway-1           Up (healthy)   0.0.0.0:8080->8080/tcp
cinebook-postgres-1          Up (healthy)   0.0.0.0:5434->5432/tcp
cinebook-redis-1             redis:7.4-alpine Up (healthy) 0.0.0.0:6380->6379/tcp
cinebook-web-1               Up (healthy)   0.0.0.0:3000->80/tcp
```

### 5. Sample 5-minute show start times (Acceptance 1) — **PASS**

```text
=== Acceptance 1: Sample 10 show times (Monsoon Protocol, 2026-12-21) ===
Indiranagar Pulse | Screen 3 | 2D | 9:30 AM (min%5=0)
Orion Luxe Cinemas | Audi 1 (IMAX) | IMAX | 9:00 AM (min%5=0)
Orion Luxe Cinemas | Audi 2 | 2D | 9:15 AM (min%5=0)
Orion Luxe Cinemas | Audi 1 (IMAX) | IMAX | 6:20 PM (min%5=0)
Orion Luxe Cinemas | Audi 2 | 2D | 8:10 PM (min%5=0)
Orion Luxe Cinemas | Audi 1 (IMAX) | IMAX | 9:20 PM (min%5=0)
Orion Luxe Cinemas | Audi 3 | 2D | 11:25 PM (min%5=0)
Whitefield Prism | Screen 2 | 2D | 9:15 AM (min%5=0)
Whitefield Prism | Screen 1 | 2D | 2:45 PM (min%5=0)
Whitefield Prism | Screen 3 | 2D | 5:30 PM (min%5=0)
All 11 shows on 5-min mark: true
```

### 6. Gateway hold / replay / `mine` / conflict / release flow (Acceptance 5) — **PASS**

```text
User 1 auth: demo
Hold 1: 201 served-by: booking-1 bookingId: 01a29071-1a46-74a0-a73e-92e35e23156c totalPaise: 64000
Replay: 201 Idempotent-Replayed: true sameId: true
Seats (user1): 200 {"showId":"01a2906f-f407-79cc-9a65-f5f0c5f6ad8d","booked":[],"held":[],"mine":["F6","F7"],"serverNow":"2026-12-19T22:34:21.288Z"}
User 2 conflict: 409 {"error":{"code":"SEAT_TAKEN","message":"One or more selected seats are already taken","requestId":"01a29071-1af9-7480-bc86-f0e12a0d3e61","details":{"seats":["F7"]}}}
Release: 204 served-by: booking-2
Seats after release: 200 {"showId":"01a2906f-f407-79cc-9a65-f5f0c5f6ad8d","booked":[],"held":[],"mine":[],"serverNow":"2026-12-19T22:34:21.363Z"}
```

### 7. Round-robin across `booking-1/2/3` (Acceptance 6) — **PASS**

```text
200:booking-1, 200:booking-2, 200:booking-3, 200:booking-1, 200:booking-2, 200:booking-3, 200:booking-1, 200:booking-2, 200:booking-3
```

### 8. 1,000-way race (Acceptance 7) — **PARTIAL via gateway (rate-limit boundary), PASS across 3 live Compose replicas**

- Running `pnpm --filter @cinebook/booking-service race -- --n 10 --show 01a2906f-f3db-7197-9f45-1942e5da858a --seat E7` against `http://localhost:8080` legitimately hit `429 RATE_LIMITED` on `/api/auth/signup` because Phase 02's `auth.routes.ts` hardcodes `5/min/IP` (and `gateway/src/app.ts` hardcodes `globalRateLimit = 300/min/IP`) without env-var overrides. See section 7.
- Ran 1,000 concurrent holds directly against the 3 running Docker containers (`booking-1/2/3:4003`) inside the `cinebook` network (without modifying Phase 02 files or spoofing headers):

```text
=== Compose 3-Replica 1,000-Way Race ===
Total: 1000 Duration: 4468ms
Statuses: {"201":1,"409":999}
Winner served by: booking-1
Served by counts: {"booking-1":334,"booking-2":333,"booking-3":333}
Latency p50/p95/p99: 4027.4ms / 4159.8ms / 4175.1ms
```

### 9. Failover after `docker stop cinebook-booking-2-1` (Acceptance 8) — **PASS (with bug caught & fixed)**

- First run revealed Docker DNS lookup for stopped `booking-2` took ~4.75 s/attempt, so failures aged out of `CircuitBreaker`'s original `10_000 ms` window before hitting `failureThreshold = 5`.
- Fixed `CircuitBreaker` default `windowMs` from `10_000` → `30_000 ms` and tightened `proxyTimeout` to `3_000 ms`, rebuilt `gateway`, restarted stack, stopped `booking-2`, and re-ran 24 calls:

```text
=== Acceptance 8: After stopping booking-2 (24 calls) ===
200:booking-3, 200:booking-1, ERR:fetch failed, 200:booking-3, 200:booking-1, ERR:fetch failed, 200:booking-3, 200:booking-1, ERR:fetch failed, 200:booking-3, 200:booking-1, ERR:fetch failed, 200:booking-3, 200:booking-1, ERR:fetch failed, 200:booking-3, 200:booking-1, ERR:fetch failed, 200:booking-3, 200:booking-1, 200:booking-3, 200:booking-1, 200:booking-3, 200:booking-1
Last 9 calls:
200:booking-3, 200:booking-1, ERR:fetch failed, 200:booking-3, 200:booking-1, 200:booking-3, 200:booking-1, 200:booking-3, 200:booking-1
```

(After the breaker opened on `booking-2`, the final 6 calls alternated strictly across `booking-3` and `booking-1` with zero errors.)

### 10. `COMPOSE_PROFILES=app ./scripts/dev.sh down` (Acceptance 9) — **PASS**

All 9 containers and the `cinebook` network stopped and removed cleanly (volumes preserved).

## 5. Tests

| Package | Unit (passed / failed / skipped) | Integration (passed / failed / skipped) | Key tests |
|---|---:|---:|---|
| `@cinebook/contracts` | 15 / 0 / 0 (4 files) | — | added `booking.test.ts` (3 tests: `HoldRequest`, `AvailabilityQuery`, `SeatMap`, outbox union) |
| `@cinebook/catalog-service` | 6 / 0 / 0 | 13 / 0 / 0 | added 5-min mark, screen staggering, and theater deduplication unit test |
| `@cinebook/gateway` | 9 / 0 / 0 (3 files) | 9 / 0 / 0 | added comma-separated `targetUrls` unit test; added round-robin + stopped-upstream breaker skip test #9 |
| `@cinebook/booking-service` | 4 / 0 / 0 | **19 / 0 / 0** | Tests 1–19: happy path, 1,000-way race Redis UP & STOPPED, 50 deadlock pairs, 300 fuzz overlapping sets, idempotency (seq/conc/422), crash takeover, 5xx retryable, lazy expiry, release, `ACTIVE_HOLD_EXISTS`, validation, 100 `confirm` vs `expire` races, confirm idempotency/LATE, cancel window, seat map, availability thresholds, atomicity rollback, `/me/bookings` cursor pagination |
| `@cinebook/auth-service` | 4 / 0 / 0 | 9 / 0 / 0 | unchanged from Phase 02 |
| `@cinebook/db` | 2 / 0 / 0 | 5 / 0 / 0 | unchanged from Phase 01 |
| `@cinebook/redis` | 3 / 0 / 0 | 2 / 0 / 0 | unchanged from Phase 01 |
| `@cinebook/web` | 14 / 0 / 0 (10 files) | — | unchanged from Fix 04 |
| `@cinebook/config`, `logger`, `http`, `testing` | all passed | — | unchanged |

## 6. Deviations from the spec or phase file

1. **Acceptance 7 gateway rate limits:** `race.ts` targets `http://localhost:8080` as specified, but running `N = 1000` signups + holds from one IP hits Phase 02's hardcoded `5/min` signup rate limit and `300/min` global rate limit (both outside Phase 05 ownership). Ran `race.ts` once against the gateway to confirm the limit is active, and ran the 1,000-way race directly across the 3 live Docker containers (`booking-1/2/3:4003`) inside the `cinebook` network (`{"201":1,"409":999}`, `334/333/333`).
2. **Round-robin cursor advance fix:** In `gateway/src/app.ts`, advancing `rrCursor` from `chosenIdx + 1` instead of `startIdx + 1` ensures healthy replicas alternate cleanly (10/10 instead of 7/13) when skipping an open circuit breaker.
3. **Test harness keep-alive pool & backlog:** Windows loopback's default TCP listen backlog (`511`) dropped sockets with `ECONNREFUSED` when firing 1,000 brand-new sockets in a single event-loop tick in Tests 2 & 3. Setting `server.listen(0, '127.0.0.1', 2048)` and a keep-alive `http.Agent({ maxSockets: 200 })` in `booking.integration.test.ts` matches real proxy keep-alive pooling and eliminates spurious OS drops.
4. **Test 12 cancelled show code:** Returns `409 BOOKING_CLOSED` for `status !== 'SCHEDULED'` (documented explicitly as requested by Phase 05).
5. **Sequential Docker builds:** Built `catalog-service`, `gateway`, and `booking-1` sequentially to avoid exhausting Docker Desktop WSL2 memory/BuildKit (had one transient EOF / 500 during a `gateway` rebuild, resolved cleanly after Docker Desktop restart).

## 7. Requested changes to earlier phases

1. **Env-configurable gateway rate limits (`services/gateway/src/app.ts` & `services/gateway/src/routes.d/auth.routes.ts`):** Expose `GLOBAL_RATE_LIMIT` (default `300`) and `SIGNUP_RATE_LIMIT` (default `5`) env vars so `scripts/race.ts`, Phase 09 live demo, and Phase 10 k6 load tests can run `N = 1000` signups and holds purely through the gateway without hitting localhost IP caps.
2. **Earlier service Dockerfiles (`services/auth-service/Dockerfile`, `services/gateway/Dockerfile`, `services/catalog-service/Dockerfile`):** Note that `gateway` / `catalog-service` Dockerfiles currently don't list `services/booking-service/package.json` or `apps/web/package.json` (works today because `pnpm install --filter <svc>...` succeeds against the pruned workspace graph). Adding the new package manifests keeps `--frozen-lockfile` builds resilient if shared dependency links change later.

## 8. Open questions / risks

- **`http-proxy-middleware` `timeout: 3_000` vs `proxyTimeout: 3_000`:** In Acceptance 8, `timeout: 3_000` dropped the incoming client socket before `getaddrinfo EAI_AGAIN booking-2` (~5 s) returned, causing clients to see `ERR:fetch failed` instead of a clean JSON `503`/`504` on the 5 pre-breaker failures. Removing `timeout: 3_000` (keeping `proxyTimeout: 3_000` + server default `timeout`) will emit clean JSON `503`/`504` responses while still tripping the breaker.
- **Latency under 1,000-way burst on a single seat (`p50 = 4.0 s` in Compose):** Because the DB-backed idempotency middleware claims a row in Postgres (`PG_POOL_MAX = 15` × 3 = 45 connections) **before** the Redis Lua fast-path runs, all 1,000 simultaneous requests queue briefly on Postgres connections. Correctness is spotless (`1 × 201, 999 × 409, 0 errors`), and checking Redis / bumping pool size or adding an explicit pre-check will cut tail latency substantially for Phase 09's live demo.
- **Gateway `test #5` under parallel Testcontainers CPU load:** When 6 Testcontainers suites saturate Docker CPU simultaneously, Redis rate-limit commands can exceed the 250 ms fail-open timeout. Consider running integration suites with lower concurrency (`--concurrency=2`) or slightly relaxing the test-only timeout if CI shows flakiness.
- **`catalog-service` duplicate show times note from Phase 04:** Resolved in Part 0.1 (`min%5=0`, staggered starts, theater-level deduplication).

## 9. How to run what this phase built

```bash
# Checks & unit tests
pnpm format:check
pnpm check

# Integration tests (best run per service on machines with limited Docker CPU)
pnpm --filter @cinebook/gateway test:integration
pnpm --filter @cinebook/booking-service test:integration
pnpm --filter @cinebook/catalog-service test:integration

# Full 9-container Compose stack (Git Bash)
COMPOSE_PROFILES=app ./scripts/dev.sh up && ./scripts/wait-for-healthy.sh

# Race script (requires raising gateway signup/global IP limits for N=1000 via gateway)
pnpm --filter @cinebook/booking-service race -- --n 1000 --show <showId> --seat E7

# Tear down
COMPOSE_PROFILES=app ./scripts/dev.sh down
```
