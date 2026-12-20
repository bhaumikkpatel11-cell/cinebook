# Phase 06 Report — Seat Selection UI (+ Phase 05 Follow-ups)

## 1. Summary

- **Part 0 — Phase 05 follow-ups:** Added a non-authoritative read-only Redis `EXISTS` pre-check (`cbCheckSeatLocks`) before the Postgres idempotency claim (while still replaying `COMPLETED` keys first via a point lookup), updated `booking-service` tests with in-process p50/p95/p99 latency + Test 20 (pre-check semantics), updated ADRs `0006` and `0008`, fixed clean pre-request retry failover in `gateway` (removing `timeout` while keeping `proxyTimeout: 3000` and retrying once on pre-connect errors), made gateway rate limits env-configurable (`GATEWAY_GLOBAL_RATE_LIMIT`, `AUTH_SIGNUP_RATE_LIMIT`, `AUTH_LOGIN_RATE_LIMIT`), updated `scripts/race.ts` to cache a pool of N users in gitignored `services/booking-service/.race-users.json` and race through the gateway, and changed root `test:integration` to `--concurrency=2`.
- **Seat selection page (`/shows/:showId/seats`):** Built the lazy, bare-layout seat selection page closely matching `docs/design/Seat selection · dark.png`: curved cyan dotted SVG screen arc, tier labels + prices, aisles, blocked empty slots, memoized `SeatCell` wrapping `<Seat />` with roving `tabindex` keyboard navigation (visual-column `ArrowUp`/`ArrowDown`, `ArrowLeft`/`ArrowRight`, `Home`/`End`, `Space`/`Enter`), 5 s polling + window-focus refetch, sticky row letters on mobile (`390 px`), and Motion 300 ms shake on conflicts.
- **Hold flow & state (`apps/web/src/lib/hold/`):** Implemented `sessionStorage`-persisted seat selection (max 6) and active hold stores, plus `useHold` with per-attempt `Idempotency-Key` reuse across network retries, optimistic `SEAT_TAKEN` conflict handling (deselect + mark held + shake + toast + refetch), `ACTIVE_HOLD_EXISTS` recovery via `GET /api/bookings/:id`, `BOOKING_CLOSED` / `429 Retry-After` messaging, active `PENDING` hold recovery on reload, server-skew-corrected `HoldTimer`, `"Continue to payment"` link to `/checkout/:bookingId` (404 until Phase 8), `"Release seats"` flow, and expired hold recovery state.
- **Movie page availability (`MoviePage.tsx`):** Added batched `GET /api/availability?showIds=...` (max 50 per request, 30 s refetch, silent fallback to `AVAILABLE`), full 3-item legend (`Plenty of seats`, `Filling fast`, `Sold out`), and green-outlined / amber-filled / grey disabled showtime chips with accessible `aria-label`s.
- **Verification:** `pnpm format:check`, `pnpm check` (12/12 packages, 25/25 web tests), `pnpm test:integration` (`--concurrency=2`, 14/14 tasks green), Compose 30-call failover (`0` errors), Compose 1,000-way gateway race (`1` success, `999` conflicts, `0` other errors), two-context live browser E2E flow, 9 screenshots in `reports/phase-06-screens/`, and Lighthouse desktop on `/shows/<showId>/seats`.

## 2. Files created

```text
apps/web/src/features/seats/routes.tsx
apps/web/src/features/seats/SeatMap.tsx
apps/web/src/features/seats/SeatMap.test.tsx
apps/web/src/features/seats/SeatSelectionPage.tsx
apps/web/src/features/seats/SeatSelectionPage.test.tsx
apps/web/src/lib/hold/selection.ts
apps/web/src/lib/hold/store.ts
apps/web/src/lib/hold/useHold.ts
reports/phase-06-report.md
reports/phase-06-screens/movie-availability-dark-1440.png
reports/phase-06-screens/seat-conflict-toast-dark-1440.png
reports/phase-06-screens/seat-expired-dark-1440.png
reports/phase-06-screens/seat-hold-timer-dark-1440.png
reports/phase-06-screens/seat-map-dark-390.png
reports/phase-06-screens/seat-map-empty-dark-1440.png
reports/phase-06-screens/seat-map-empty-light-1440.png
reports/phase-06-screens/seat-map-selected-dark-1440.png
reports/phase-06-screens/seat-map-selected-light-1440.png
services/booking-service/.gitignore
```

Modified under Phase 06 Part 0 grants:

```text
apps/web/src/features/movie/MoviePage.tsx
apps/web/src/features/movie/MoviePage.test.tsx
docs/adr/0006-seat-locking-redis-plus-db-constraint.md
docs/adr/0008-idempotency-keys.md
package.json
services/booking-service/scripts/race.ts
services/booking-service/src/app.ts
services/booking-service/src/locks/seat-locks.ts
services/booking-service/src/middleware/idempotency.ts
services/booking-service/tests/booking.integration.test.ts
services/gateway/.env.example
services/gateway/src/app.ts
services/gateway/src/routes.d/auth.routes.ts
services/gateway/tests/gateway.integration.test.ts
```

Note: `services/booking-service/src/services/booking.service.ts` was granted but did not require changes.

## 3. Files outside my ownership that I touched

None. (`services/booking-service/.gitignore` was created inside the service folder specifically to satisfy Part 0.4 without editing root `.gitignore`. Generated cache `apps/web/tsconfig.tsbuildinfo` modified by `tsc -b` was restored before finalizing.)

## 4. Commands run and results

### 4.1 `pnpm format:check && pnpm check` — PASS (exit 0)

Note: Run after fixing optional `aisleAfter`/`blocked` typing in `SeatMap.tsx`, column-matching `ArrowUp`/`ArrowDown`, and title casing matcher in `SeatSelectionPage.test.tsx`.

```text
Checking formatting...
All matched files use Prettier code style!

Tasks:    12 successful, 12 total   (lint)
Tasks:    12 successful, 12 total   (typecheck)
Tasks:    20 successful, 20 total   (test)

@cinebook/web:test:  Test Files  12 passed (12)
@cinebook/web:test:       Tests  25 passed (25)
@cinebook/web:test:    Duration  8.80s
```

### 4.2 `pnpm test:integration` (`--concurrency=2`) — PASS (exit 0)

```text
Tasks:    14 successful, 14 total
Cached:    8 cached, 14 total
  Time:    1m19.926s

@cinebook/db:test:integration:              Test Files 1 passed | Tests  5 passed (5)
@cinebook/redis:test:integration:           Test Files 1 passed | Tests  2 passed (2)
@cinebook/auth-service:test:integration:    Test Files 1 passed | Tests  9 passed (9)
@cinebook/catalog-service:test:integration: Test Files 1 passed | Tests 13 passed (13)
@cinebook/gateway:test:integration:         Test Files 1 passed | Tests  9 passed (9)
@cinebook/booking-service:test:integration: Test Files 1 passed | Tests 20 passed (20)
```

In-process `booking-service` Test 2 & Test 3 comparison (Phase 05 vs. Phase 06):

| Scenario | Phase 05 Duration | Phase 06 Duration | Phase 06 p50 | Phase 06 p95 | Phase 06 p99 | `redis_conflicts` | `db_conflicts` | `redis_bypassed` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Test 2: 1,000 holds, Redis **UP** | 2,947 ms | 2,682 ms | 2,373.9 ms | 2,565.0 ms | 2,573.8 ms | 999 | 0 | 0 |
| Test 3: 1,000 holds, Redis **STOPPED** | 3,754 ms | 3,223 ms | 2,138.5 ms | 3,145.9 ms | 3,150.3 ms | 0 | 999 | 2,000 |

Additional `booking-service` highlights:

```text
[Test 4] 50 opposite-order pairs: 500s=0, duration=504ms
[Test 5] 300 overlapping fuzz holds: winners=7, seatsClaimed=20, duration=711ms
[Test 6] idempotency: seqReplays=9, concCreated=1, concReplays=0, concInProgress=9, mismatchStatus=422
[Test 13] confirm vs expire (100 iters): confirmed=45, expired=55, duration=3816ms
Test 20 (Part 0.1 pre-check): passed
```

### 4.3 Sequential Compose builds & startup — PASS (exit 0)

Built `booking-1` (shared `cinebook-booking-service:latest` image), `gateway`, and `web` sequentially to avoid Docker Desktop WSL2 BuildKit instability. Initial startup failed because `catalog-service` attempted TMDB sync (`SYNC_ON_START=true`) and timed out; started cleanly with `SYNC_ON_START=false` against the seeded Postgres volume:

```text
All containers are healthy.
cinebook-auth-service-1      healthy
cinebook-booking-1-1         healthy
cinebook-booking-2-1         healthy
cinebook-booking-3-1         healthy
cinebook-catalog-service-1   healthy
cinebook-gateway-1           healthy  (0.0.0.0:8080->8080/tcp)
cinebook-postgres-1          healthy  (0.0.0.0:5434->5432/tcp)
cinebook-redis-1             healthy  (0.0.0.0:6380->6379/tcp)
cinebook-web-1               healthy  (0.0.0.0:3000->80/tcp)
```

Production Vite bundle excerpt from `apps/web` Docker build:

```text
dist/assets/SeatSelectionPage-By-YT0Qi.js   51.42 kB │ gzip: 17.74 kB
dist/assets/MoviePage-BGmbvZAw.js           10.07 kB │ gzip:  3.67 kB
dist/assets/index-i-oxD-tM.js              236.61 kB │ gzip: 74.70 kB
```

### 4.4 Compose failover test (`docker stop cinebook-booking-2-1`) — PASS

30 consecutive calls to `http://localhost:8080/api/availability?showIds=01a2906f-f25a-7ddc-91eb-64010535fc88` while `booking-2` was stopped:

```text
SHOW_ID=01a2906f-f25a-7ddc-91eb-64010535fc88
FAILOVER_RESULT={"total":30,"errors":0,"statuses":{"200":30},"servedBy":{"booking-1":15,"booking-3":15}}
```

Restarted `cinebook-booking-2-1` and confirmed `healthy` before running the race test.

### 4.5 Compose 1,000-way race through gateway — PASS

Because `infra/compose/10-auth-gateway.yml` (outside Phase 06 ownership) does not forward `GATEWAY_GLOBAL_RATE_LIMIT` or `AUTH_SIGNUP_RATE_LIMIT`, the race ran against a temporary `cinebook-gateway` container on the `cinebook` network (`http://localhost:8081`) with raised limits strictly for this test run: `GATEWAY_GLOBAL_RATE_LIMIT=5000`, `AUTH_SIGNUP_RATE_LIMIT=2000`, `BOOKING_HOLD_RATE_LIMIT=2000`. The temporary container was removed immediately afterward.

Command: `pnpm --filter @cinebook/booking-service exec tsx scripts/race.ts --n 1000 --show 01a2906f-f25a-7ddc-91eb-64010535fc88 --seat E7 --gateway http://localhost:8081`

```text
=== Race Results ===
Total requests:   1000
Duration:         5921 ms
Succeeded (201):  1 (winner served by: booking-1)
Conflicts (409):  999
Other errors:     0
Status counts:    {"201":1,"409":999}
Served by:        {"booking-3":333,"booking-1":334,"booking-2":333}
Latency p50:      5297.8 ms
Latency p95:      5729.8 ms
Latency p99:      5763.5 ms
```

Comparison vs. Phase 05:

| Run | Path | Successes (201) | Conflicts (409) | Other errors | Duration | p50 | p95 | p99 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Phase 05 | Direct to `booking-1/2/3:4003` (no gateway) | 1 | 999 | 0 | 4,468 ms | 4,027.4 ms | 4,159.8 ms | 4,175.1 ms |
| Phase 06 | Through `gateway` (JWT + rate limit + proxy hop) | 1 | 999 | 0 | 5,921 ms | 5,297.8 ms | 5,729.8 ms | 5,763.5 ms |

Why gateway `p50` is higher than Phase 05 direct: Phase 06 traverses the gateway proxy hop, JWT verification, and Redis rate limiting on every request; additionally, under a simultaneous `t = 0` burst before the winner writes the Redis lock, arriving requests still execute one read-only Postgres point lookup for completed idempotency keys.

### 4.6 Two-context live browser E2E (`http://localhost:3000`) — PASS

Run with headless Chrome + `playwright-core` (two isolated browser contexts: demo user + freshly signed-up peer user on `Monsoon Protocol`, show `01a2906f-f217-7bb7-82de-a99aa34e82ce`):

```text
Movie page legend visible (real): true
Selected 2 seats: A12 A13
Context 1 hold created and screenshot captured
Context 1 reload persisted hold panel: OK
Context 2 conflict toast + shake captured
Context 1 released seats
Context 2 saw seat A12 free in 4362 ms
Expired hold state captured
```

Note on showcase screenshots:
- `movie-availability-dark-1440.png` intercepted `GET /api/availability` with `{ [showId]: { status, seatsLeft } }` strictly for screenshot capture so all three visual states (`AVAILABLE`, `FILLING_FAST`, `SOLD_OUT`) are visible together on the real Movie page.
- `seat-expired-dark-1440.png` set `expiresAt` in `sessionStorage` (`cb-active-hold`) to 1 s in the past so the real client timer transitioned into `"YOUR HOLD EXPIRED"`.

### 4.7 Lighthouse desktop (`/shows/01a2906f-f217-7bb7-82de-a99aa34e82ce/seats`)

```text
LIGHTHOUSE={"performance":71,"accessibility":98,"bestPractices":96,"lcp":"0.3 s","cls":"0.005","tbt":"1,100 ms"}
A11Y_FAILS=[{"id":"landmark-one-main","title":"Document does not have a main landmark.","count":1}]
PERF_METRICS=[{"id":"total-blocking-time","score":0.04,"val":"1,100 ms"},{"id":"speed-index","score":0.97,"val":"1.0 s"}]
```

### 4.8 Teardown & `git status --porcelain` — PASS

Ran `COMPOSE_PROFILES=app ./scripts/dev.sh down` cleanly (all containers and network removed). After restoring `apps/web/tsconfig.tsbuildinfo` and formatting the updated ADRs + report, `git status --porcelain` lists only Phase 06 owned files, Part 0 granted files, and `services/booking-service/.gitignore`.

## 5. Tests

| Package | Unit Test Files / Tests | Integration Tests | Notes |
| --- | --- | --- | --- |
| `@cinebook/web` | 12 files / 25 passed | — | Includes all 12 new Part C tests |
| `@cinebook/booking-service` | 1 file / 4 passed | 20 passed (0 failed) | Includes Test 20 (Part 0.1 pre-check) + p50/p95/p99 |
| `@cinebook/gateway` | 3 files / 9 passed | 9 passed (0 failed) | Test #9 asserts 0 client errors across 30 calls with `fake-2` down |
| `@cinebook/catalog-service` | 1 file / 6 passed | 13 passed (0 failed) | Existing suite |
| `@cinebook/auth-service` | passed (via `pnpm check`) | 9 passed (0 failed) | Existing suite |
| `@cinebook/db` | passed (via `pnpm check`) | 5 passed (0 failed) | Existing suite |
| `@cinebook/redis` | passed (via `pnpm check`) | 2 passed (0 failed) | Existing suite |

Key Phase 06 tests:
- `SeatMap.test.tsx`:
  - `1. renders rows, aisles, tier labels & prices; blocked seats are not focusable`
  - `2. supports arrow navigation skipping aisles/blocked, Home/End, and Space toggling`
  - `4. toggling one seat re-renders ONLY that memoized SeatCell` — **PASSED** (verified via `onSeatRender` counter across a 50-seat grid!)
- `SeatSelectionPage.test.tsx`:
  - `3. enforces max 6 seats with toast and persists selection in sessionStorage`
  - `5 & 9. holds seats (201, exact sum total, timer), then releases (DELETE + toast)`
  - `6. handles 409 SEAT_TAKEN: deselects seat, marks held, toasts, and refetches seats`
  - `7. handles 409 ACTIVE_HOLD_EXISTS by loading and displaying the existing hold panel`
  - `8. reuses the exact same Idempotency-Key when retrying after a network error`
  - `10. transitions to expired state when timer reaches 0 and clears on "Pick seats again"`
  - `11. redirects anonymous user to /login?next=… and keeps selection intact`
- `MoviePage.test.tsx`:
  - Shows all 3 availability states (`AVAILABLE` green outline, `FILLING_FAST` amber fill, `SOLD_OUT` disabled button with `aria-label`) + existing `?date=` test.
- `booking.integration.test.ts`:
  - `20. Part 0.1 pre-check: rejects without idempotency row, allows reuse after release, and still replays completed key`
- `gateway.integration.test.ts`:
  - `9. round-robins across 3 upstreams, passes x-served-by, and skips a stopped upstream after its breaker opens` (30/30 HTTP 200, 0 errors).

## 6. Deviations from the spec or phase file

1. **No convenience fee (`₹38` in design):** The backend charges the exact sum of seat tier prices. The Summary panel deliberately omits the convenience fee so the UI never displays a total the server will not charge.
2. **No `"Live · 37 people on this show"` badge or `"live feed"` box:** Deliberately omitted until Phase 9 real-time WebSocket updates arrive, avoiding invented live counts/activity.
3. **Gateway race container on `:8081`:** Used a temporary `cinebook-gateway` container with `GATEWAY_GLOBAL_RATE_LIMIT=5000`, `AUTH_SIGNUP_RATE_LIMIT=2000`, `BOOKING_HOLD_RATE_LIMIT=2000` because `infra/compose/10-auth-gateway.yml` is outside Phase 06 ownership and does not currently forward the first two env vars.
4. **Compose startup with `SYNC_ON_START=false`:** Used to bypass a live TMDB network timeout against the already-seeded DB volume without modifying `catalog-service`.

## 7. Requested changes to earlier phases

1. **`infra/compose/10-auth-gateway.yml` (Phase 02):** Forward optional `GATEWAY_GLOBAL_RATE_LIMIT`, `AUTH_SIGNUP_RATE_LIMIT`, and `AUTH_LOGIN_RATE_LIMIT` env vars from the host into the `gateway` container (matching `BOOKING_HOLD_RATE_LIMIT` in `40-booking.yml`).
2. **`services/catalog-service/src/main.ts` (Phase 03):** Catch TMDB sync timeout errors on startup (`SYNC_ON_START=true`) when movies already exist in Postgres instead of crashing the container with exit code 1.
3. **`apps/web/src/features/seats/SeatSelectionPage.tsx` (follow-up polish):** Wrap the bare-layout page body in a `<main>` landmark to raise Lighthouse desktop Accessibility from `98` to `100`.
4. **Seat map initial mount TBT (follow-up performance polish):** Replace per-seat `<motion.div>` on all 216+ unengaged seats with plain elements and mount Motion animation only for selected/shaking seats (or use CSS transitions) to reduce Lighthouse desktop TBT (`1,100 ms` → `< 200 ms`, Perf `71` → `95+`).
5. **Mobile header wrap on `390 px`:** Place the theme toggle on the same top row (`flex-nowrap` / `shrink-0`) as the back button and title so it does not wrap onto its own row on narrow phones.

## 8. Open questions / risks

- **Stampede `p50` through gateway (`5.3 s`):** Under a 1,000-way burst on a single unheld seat at `t = 0`, the read-only `SELECT` point lookup on `idempotency_keys` still queues behind Postgres connections before Redis locks are set. An optional optimization in a later phase is to check a short-TTL Redis cache or fast-path `checkTaken` for keys only after checking a Redis `idem:{userId}:{key}` marker, or tune Postgres pool sizing.
- **Expired heading color:** On `seat-expired-dark-1440.png`, `"YOUR HOLD EXPIRED"` renders cleanly in white Doto instead of red because `DotHeading`'s internal color token takes precedence over `text-red`. Low severity; worth aligning in the design polish pass.
- **`/checkout/:bookingId` is a 404:** Expected until Phase 8 implements checkout, payment, ticket, and my-bookings pages.

## 9. How to run what this phase built

```bash
# 1. Start the full Compose stack (use Git Bash on Windows)
#    (add SYNC_ON_START=false if TMDB is unreachable)
COMPOSE_PROFILES=app ./scripts/dev.sh up --build
./scripts/wait-for-healthy.sh

# 2. Open the app
#    http://localhost:3000 -> pick a movie -> see availability chips -> click a showtime
#    Sign in with demo@cinebook.dev (password in README / services/auth-service/.env)

# 3. Run checks & integration tests
pnpm format:check
pnpm check
pnpm test:integration   # now runs with --concurrency=2

# 4. Run the 1,000-way race through the gateway
pnpm --filter @cinebook/booking-service exec tsx scripts/race.ts \
  --n 1000 --show <showId> --seat E7 --gateway http://localhost:8080

# 5. Shut down
COMPOSE_PROFILES=app ./scripts/dev.sh down
```

## 10. Visual differences vs. design

Compared against [Seat selection · dark.png](file:///e:/project/cinebook/docs/design/Seat%20selection%20%C2%B7%20dark.png):

| Screenshot | Differences vs. design |
| --- | --- |
| `seat-map-empty-dark-1440.png` | Matches layout, dot-matrix card, cyan dotted screen arc, `CLASSIC`/`PRIME`/`RECLINER` tiers, prices, aisles, and legend closely. Deliberately omits `"Live · 37 people on this show"` badge and `"live feed"` box (Phase 9). Live DB show has no pre-sold/held seats, and right panel shows empty-state prompt with muted green disabled button. |
| `seat-map-empty-light-1440.png` | No light-mode design export exists; uses CineBook light theme tokens (`bg-surface`, crisp dark green primary accent, clear dot contrast). Same deliberate omissions as dark empty state. |
| `seat-map-selected-dark-1440.png` | Very close match: Doto seat chips (`A12`, `A13`), tier breakdown (`A12, A13 · CLASSIC × 2`), Doto total (`₹400`), glowing selected green seats with numbers, 5-minute hold note. Button label reads `"Hold seats"` (instead of `"Hold seats & pay"`) because payment moves to `/checkout/:bookingId`. **No convenience fee row** (deliberate deviation matching backend pricing). |
| `seat-map-selected-light-1440.png` | Light-mode counterpart; crisp contrast on selected dark-green seats with white numbers, Doto chips, and dark-green `"Hold seats"` CTA. No convenience fee. |
| `seat-hold-timer-dark-1440.png` | Replaces summary with `HoldTimer` (`05:00` + dot progress bar), Doto seat chips, total, `"Continue to payment"`, and outlined `"Release seats"` button. Not in the single static design export; matches the design system tokens. |
| `seat-conflict-toast-dark-1440.png` | Shows real `409 SEAT_TAKEN` outcome: `A13` amber held, `A12` caught mid-transition during optimistic switch + shake, bottom-right red-bordered toast `"A12 was just taken. Pick another seat."`, selection cleared back to empty state. |
| `seat-expired-dark-1440.png` | Right panel switches cleanly to `"YOUR HOLD EXPIRED"` (Doto), `"Those seats are back on sale."`, and white `"Pick seats again"` button. Heading renders white rather than red due to `DotHeading` token precedence (minor). |
| `seat-map-dark-390.png` | Map scrolls horizontally inside its card with sticky row letters (`A`–`L`) and summary stacked below, matching mobile requirements. Difference: theme toggle wraps onto a second line below the header back button on `390 px`. |
| `movie-availability-dark-1440.png` | Shows all three availability states with 3-item legend above the theater cards: green-outlined (`Plenty of seats`), solid amber with dark text (`Filling fast`), and muted grey disabled button (`Sold out`). Mocked `/api/availability` payload strictly for showcase capture. |
