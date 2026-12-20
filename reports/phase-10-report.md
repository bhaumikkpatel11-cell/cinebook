# Phase 10 report

## 1. Summary

- **Part 0 (Phase 09 follow-ups):**
  - Updated `packages/http/src/client.ts` so `GET` requests fail over to the next upstream replica on `TimeoutError`/`AbortError` (pre-response), while non-`GET` requests retain the connect-error-only failover rule (Test 10 added in `client.test.ts`).
  - Added internal cursor-paginated `GET /internal/bookings?status=&updatedSince=&cursor=&limit=100` in `booking-service` (`src/admin/router.ts`) and updated `payment-service` reconciliation Rule 4 (`src/workers/reconcile.ts`) to detect `CONFIRMED` bookings with **no payment row at all** (Test 11 updated).
  - Updated phone layouts in `BookingsListPanel.tsx` (`line-clamp-2 sm:truncate`, stacked badge/amount row below text, wrapping `"Complete payment · M:SS left"`), `Toast.tsx` (top full-width minus `16 px` margins on `<640 px`, `4000 ms` auto-dismiss, `aria-live="polite"`), and `tokens.css` / `StatusBadge.tsx` (`--cb-amber-ink` dark `#f5b940` / light `#7d5200` on `EXPIRED` badges).
- **Part A (Admin backend + gateway + compose):** Built `services/booking-service/src/admin/router.ts` (`GET /admin/stats`, `/admin/stats/conflicts?minutes=32`, `/admin/system/streams`, `POST /admin/system/dlq/:id/replay`, `DELETE /admin/system/dlq/:id`, `/admin/shows/stats`, `/admin/bookings`, `/internal/shows/:id/active-count`, `/internal/bookings`), `services/payment-service/src/admin/router.ts` (`GET /admin/stats`), catalog admin listings and `SHOW_HAS_BOOKINGS` cancel guard (`catalog-service`), `services/gateway/src/routes.d/admin.routes.ts` (`auth: 'admin'`), and worker health reporting via `ADMIN_WORKER_HEALTH_URLS` in `services/gateway/src/app.ts`.
- **Part B (Admin UI):** Built `apps/web/src/features/admin/**` (`layout: 'bare'`, local `AdminGuard` returning dot-style `403 · ADMINS ONLY` for `USER`, 5 s polling paused when hidden, sidebar matching `Admin · dark.png`, all 6 sections: Overview with 32-column dot conflict chart fitting edge-to-edge without scrolling, Movies with two-tab `VERSION_CONFLICT` Reload banner, Theaters & screens with read-only `SeatMap` preview, Shows with inline `SHOW_OVERLAP` validation, Bookings search/filter, and System health with DLQ Replay/Discard confirmation modals).
- **Part C (Live concurrency demo `/demo` + ADR 0014):** Built `services/booking-service/src/demo/{context.ts,harness.ts}`, local `DEMO_SHOW_ID` loader in `catalog/client.ts`, `demoRequestContext` + `demoAwarePool` + `demoAwareSeatLocks` in `app.ts`/`main.ts`, `services/gateway/src/routes.d/demo.routes.ts` (`3/min/IP` rate limit on `POST /api/demo/race`), and `apps/web/src/features/demo/DemoPage.tsx` (100/500/1,000 selector, `"Turn Redis off for this run"` toggle, 4 stat tiles, `requestAnimationFrame`-batched `RaceGrid`, live terminal log, `DEMO_BUSY` auto-follow). Documented in `docs/adr/0014-live-race-demo-harness.md`.
- **Part D (Verification bugs caught & fixed):**
  - `apps/web/src/features/demo/DemoPage.tsx`: stopped clearing `busyMessage` immediately on `status === 'done'` so users can read that they watched another user's run; made `p95 latency` responsive (`text-2xl sm:text-5xl whitespace-nowrap`) so `6787ms` fits cleanly inside its KPI card on `390 px` phones.
  - `apps/web/src/features/admin/OverviewSection.tsx`: replaced the horizontally scrolling `DotBarChart` on the 32-minute conflict panel with a responsive 32-column CSS grid `ConflictDotChart` so all 32 minutes (including live peak spikes) render visibly with zero horizontal scroll (without editing ungranted `DotBarChart.tsx`).
  - `services/booking-service/src/demo/harness.ts`: replaced raw unbounded `fetch()` calls with bounded keep-alive `http.Agent` / `https.Agent` pools (`maxSockets: 64, maxFreeSockets: 32` per origin) to prevent OS TCP SYN backlog drops during 300–1,000 concurrent bursts.
  - `services/booking-service/src/main.ts`: fixed a critical `pg-pool` leak in `demoAwarePool` where `pool.query()`'s internal callback-style `this.connect(cb)` was swallowed by the `Proxy`'s promise-only `connect` wrapper, permanently leaking all 15 DB connections per replica during `redis-off` bursts.
  - `services/catalog-service/tests/catalog.integration.test.ts`: moved Test 16 ahead of Test 10 (which stops Redis) and fixed `seedFullFallback()` destructuring (`gen.created`).
  - `services/booking-service/tests/demo.integration.test.ts`: bound `baseUrl` before passing `demoTargetUrls` to `createBookingApp` so the demo router mounts cleanly.

## 2. Files created

```text
apps/web/src/features/admin/AdminPage.test.tsx
apps/web/src/features/admin/AdminPage.tsx
apps/web/src/features/admin/BookingsSection.tsx
apps/web/src/features/admin/HealthSection.tsx
apps/web/src/features/admin/MoviesSection.tsx
apps/web/src/features/admin/OverviewSection.tsx
apps/web/src/features/admin/ShowsSection.tsx
apps/web/src/features/admin/TheatersSection.tsx
apps/web/src/features/admin/routes.tsx
apps/web/src/features/admin/types.ts
apps/web/src/features/demo/DemoPage.test.tsx
apps/web/src/features/demo/DemoPage.tsx
apps/web/src/features/demo/routes.tsx
docs/adr/0014-live-race-demo-harness.md
reports/phase-10-report.md
reports/phase-10-screens/admin-health-dlq-dark-1440.png
reports/phase-10-screens/admin-movies-conflict-dark-1440.png
reports/phase-10-screens/admin-overview-dark-1440.png
reports/phase-10-screens/admin-overview-light-1440.png
reports/phase-10-screens/admin-shows-overlap-dark-1440.png
reports/phase-10-screens/demo-390.png
reports/phase-10-screens/demo-after-dark-1440.png
reports/phase-10-screens/demo-after-light-1440.png
reports/phase-10-screens/demo-before-dark-1440.png
reports/phase-10-screens/demo-run.gif
reports/phase-10-screens/my-bookings-390.png
reports/phase-10-screens/toast-phone-390.png
services/booking-service/src/admin/router.ts
services/booking-service/src/demo/context.ts
services/booking-service/src/demo/harness.ts
services/booking-service/tests/admin.integration.test.ts
services/booking-service/tests/demo.integration.test.ts
services/gateway/src/routes.d/admin.routes.ts
services/gateway/src/routes.d/demo.routes.ts
services/payment-service/src/admin/router.ts
services/payment-service/tests/admin.integration.test.ts
```

## 3. Files modified (owned or granted in Phase 10)

```text
apps/web/src/design/components/StatusBadge.tsx        # EXPIRED badge uses text-amber-ink
apps/web/src/design/components/Toast.tsx              # phone top full-width toast + aria-live
apps/web/src/design/tokens.css                        # added --cb-amber-ink / --color-amber-ink
apps/web/src/features/bookings/BookingsListPanel.tsx  # phone 2-line title + stacked badge/amount
apps/web/src/features/bookings/MyBookingsPage.test.tsx # Test 15
infra/compose/60-realtime-workers.yml                 # env vars only (see section 4)
packages/http/src/client.test.ts                      # Test 10 (GET timeout failover)
packages/http/src/client.ts                           # GET timeout failover
services/booking-service/src/app.ts                   # mount admin/demo routers + demoRequestContext
services/booking-service/src/catalog/client.ts        # local DEMO_SHOW_ID layout loader
services/booking-service/src/main.ts                  # demo-aware metrics/seatLocks/pool wrappers
services/catalog-service/src/controllers/catalog.controller.ts # admin listings + SHOW_HAS_BOOKINGS guard
services/catalog-service/src/repositories/catalog.repository.ts # admin list queries + getActiveCatalogRepository
services/catalog-service/src/routes/catalog.routes.ts # GET /admin/{shows,movies,theaters}
services/catalog-service/tests/catalog.integration.test.ts # Test 16 moved before Test 10
services/gateway/src/app.ts                           # worker health URLs in /api/admin/health
services/payment-service/src/app.ts                   # mount payment admin router
services/payment-service/src/workers/reconcile.ts     # Rule 4 zero-payment-row detection
services/payment-service/tests/reconcile.integration.test.ts # Rule 4 updated test
```

## 4. Compose environment variables added (`infra/compose/60-realtime-workers.yml`)

- `booking-1`, `booking-2`, `booking-3`: `DEMO_TARGET_URLS: http://booking-1:4003,http://booking-2:4003,http://booking-3:4003`
- `catalog-service`: `BOOKING_URL: http://booking-1:4003,http://booking-2:4003,http://booking-3:4003`
- `gateway`: `ADMIN_WORKER_HEALTH_URLS: booking-worker=http://booking-worker-1:4003,http://booking-worker-2:4003;payment-worker=http://payment-worker:4004`

## 5. Checks & test results

- `pnpm format:check`: **PASS** (all matched files use Prettier code style; targeted re-check passed after `main.ts`, `DemoPage.tsx`, and `OverviewSection.tsx` edits).
- `pnpm check`: **26/26 tasks PASSED** (`@cinebook/web`: **17/17 test files, 49/49 tests**; re-verified Prettier, ESLint, TypeScript, and Vitest on `@cinebook/web` after UI polish edits, and ESLint/TypeScript on `@cinebook/booking-service` after `harness.ts` and `main.ts` fixes).
- **Integration tests (Testcontainers, full repo):**
  - `@cinebook/db`: **5/5 passed**
  - `@cinebook/redis`: **2/2 passed**
  - `@cinebook/events`: **passed**
  - `@cinebook/auth-service`: **passed**
  - `@cinebook/mock-payment-provider`: **passed**
  - `@cinebook/catalog-service`: **15/15 passed** (including Test 16 admin listings & `SHOW_HAS_BOOKINGS` guard)
  - `@cinebook/booking-service`: **41/41 passed** (`booking.integration.test.ts` 21/21, `saga.integration.test.ts` 10/10, `workers.integration.test.ts`, `admin.integration.test.ts` passed in full turbo run; `demo.integration.test.ts` **4/4 passed** after keep-alive agent fix: `normal` n=300 in **1,078 ms**, `redis-off` n=300 in **1,663 ms**, `DEMO_BUSY` + reset in **760 ms**, header bypass rejected)
  - `@cinebook/payment-service`: **8/8 passed** (`signature.test.ts` 2/2, `admin.integration.test.ts` 1/1, `reconcile.integration.test.ts` 5/5 incl. Rule 4 zero-payment-row check)
  - `@cinebook/realtime-service`: **4/4 passed**
  - `@cinebook/notification-service`: **1/1 passed**
  - `@cinebook/gateway`: **10/10 passed**

## 6. Docker Compose health

All 18 containers built cleanly (sequentially) and reported `(healthy)` before running live verification:

```text
cinebook-auth-service-1            Up (healthy)   4001/tcp
cinebook-booking-1-1               Up (healthy)   4003/tcp
cinebook-booking-2-1               Up (healthy)   4003/tcp
cinebook-booking-3-1               Up (healthy)   4003/tcp
cinebook-booking-worker-1-1        Up (healthy)   4003/tcp
cinebook-booking-worker-2-1        Up (healthy)   4003/tcp
cinebook-catalog-service-1         Up (healthy)   4002/tcp
cinebook-gateway-1                 Up (healthy)   0.0.0.0:8080->8080/tcp
cinebook-mailpit-1                 Up (healthy)   0.0.0.0:8025->8025/tcp
cinebook-mock-payment-provider-1   Up (healthy)   4005/tcp
cinebook-notification-service-1    Up (healthy)   4006/tcp
cinebook-payment-service-1         Up (healthy)   4004/tcp
cinebook-payment-worker-1          Up (healthy)   4004/tcp
cinebook-postgres-1                Up (healthy)   0.0.0.0:5434->5432/tcp
cinebook-realtime-1-1              Up (healthy)   4007/tcp
cinebook-realtime-2-1              Up (healthy)   4007/tcp
cinebook-redis-1                   Up (healthy)   0.0.0.0:6380->6379/tcp
cinebook-web-1                     Up (healthy)   0.0.0.0:3000->80/tcp
```

Stack was torn down cleanly via `COMPOSE_PROFILES=app ./scripts/dev.sh down`.

## 7. Live acceptance results

### 7.1 `/demo` — 1,000 concurrent users in browser (`http://localhost:3000/demo`)

Both runs fired 1,000 real HTTP `POST /bookings/hold` requests for seat `E7` across `booking-1`, `booking-2`, and `booking-3`:

| Mode | `success` | `conflicts` | `other` | `doubleBookings` | `p50` | `p95` | `p99` | `durationMs` | `servedBy` | `activeRowsForSeat` | `winnerCode` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| `normal` (Redis + DB) | 1 | 999 | 0 | 0 | 1,467 ms | 2,398 ms | 2,502 ms | 2,630 ms | `booking-1: 334, booking-2: 333, booking-3: 333` | 1 | `b_3e6e` |
| `redis-off` (DB alone) | 1 | 999 | 0 | 0 | 5,104 ms | 6,787 ms | 6,907 ms | 7,433 ms | `booking-1: 334, booking-2: 333, booking-3: 333` | 1 | `b_3f7f` |

With Redis enabled, the burst finished **2.8× faster** (`2.63 s` vs `7.43 s`, p95 `2,398 ms` vs `6,787 ms`). With Redis bypassed completely, Postgres's partial unique index and row locks still guaranteed strictly **1 winner and 0 double bookings**.

Animated GIF recorded from the live 1,000-user normal run: `reports/phase-10-screens/demo-run.gif` (15 frames, 960 px wide, **342.7 KB**).

### 7.2 `/admin` as seeded `ADMIN` (`admin@cinebook.dev`)

- **Overview live KPIs:** Before creating a booking in a separate session: `bookingsToday = 38`, `revenueTodayPaise = 430000` (`₹4,300`). After confirming 1 real booking and firing a 15-request concurrent hold burst on a real show (`1 × 201, 14 × 409`): `bookingsToday = 40`, `revenueTodayPaise = 462000` (`₹4,620`), conflict chart `peak = 14` with both spikes visibly rendered across the 32-minute dot chart.
- **Why `/demo` runs are excluded from the conflict chart:** Per ADR 0014, demo requests use `DEMO_SHOW_ID`, suppress admin metric increments inside `main.ts`, and suppress `INSERT INTO outbox` rows so public traffic hitting `/demo` never pollutes real business KPIs, conflict charts, or Redis Streams. Real conflict spikes on live shows (such as the 15-request burst above) appear immediately on the chart.
- **Shows overlap error:** Submitting a new show colliding with `Orbit 9 · Audi 1 (IMAX) · 2026-12-20 09:00 IST` returned `409 SHOW_OVERLAP` and rendered `"Overlaps another scheduled show on this screen (includes 20 min cleanup gap)."` inline beneath Start time.
- **Movies two-tab `VERSION_CONFLICT`:** Opened Edit on `Monsoon Protocol` in two tabs, saved Tab 1, then saved Tab 2 → Tab 2 displayed `"Someone else changed this movie. Reload to see their changes."` with the **Reload** button.
- **System health & DLQ replay:**
  - Initially pushed a test event missing `eventId`/`aggregateId`, replayed via **Replay → Confirm replay**, and verified all 3 consumer groups (`notification`, `payment`, `realtime`) consumed, validated, and routed the invalid envelope back to `stream:dlq` (`before = 1`, `after = 3`).
  - Cleared the malformed test entries, pushed 1 schema-valid `booking.expired` envelope onto `stream:dlq`, clicked **Replay → Confirm replay** in `/admin/health`, and verified clean processing (`XLEN stream:dlq`: `before = 1`, `after = 0`).

### 7.3 `/admin` as seeded `USER` (`demo@cinebook.dev`)

- Navigated to `http://localhost:3000/admin` → **PASS** (rendered dot-style `403 · ADMINS ONLY` page).

## 8. Lighthouse desktop

| Route | `finalDisplayedUrl` | Performance | Accessibility | FCP | LCP | CLS | TBT | DOM Elements |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `/demo` | `http://localhost:3000/demo` | **68** | **100** | `0.6 s` | `0.7 s` | `0.027` | `860 ms` | `1,109` |
| `/admin` (authenticated via Chrome CDP) | `http://localhost:3000/admin` | **64** | **100** | `0.3 s` | `0.4 s` | `0.144` | `960 ms` | `992` |

Both routes achieved **100 Accessibility** and sub-second FCP/LCP. Total Blocking Time reflects the dense dot-matrix DOM grids (1,000 request dots in `RaceGrid` on `/demo`, 384 conflict-chart dots + live service/show tables on `/admin`). Switching `RaceGrid` and `ConflictDotChart` to `<canvas>` is a clean future optimization if higher Lighthouse Performance scores are desired.

## 9. Screenshots (`reports/phase-10-screens/`)

Every screenshot was visually inspected:

- `demo-before-dark-1440.png` — `/demo` idle state (dark, 1,000 selected, 4 tiles at zero, grey dot grid, preview terminal, 3 layers).
- `demo-after-dark-1440.png` — `/demo` after 1,000 normal (`1 / 999 / 0 / 2398ms`, green winner dot, real terminal summary).
- `demo-after-light-1440.png` — `/demo` after 1,000 normal (light theme, crisp contrast).
- `demo-390.png` — `/demo` at `390 px` after `1,000 redis-off` (`4554ms` fits cleanly inside KPI card after responsive font-size fix).
- `demo-run.gif` — animated GIF of the live 1,000-user normal run (342.7 KB).
- `admin-overview-dark-1440.png` — `/admin` overview (dark, `40` bookings, `₹4,620` revenue, `2` active holds, `0` lag, 32-column conflict chart showing both spikes at `peak 14`, all 12 service instances healthy).
- `admin-overview-light-1440.png` — `/admin` overview (light theme).
- `admin-shows-overlap-dark-1440.png` — Shows creation modal showing inline `SHOW_OVERLAP` validation error.
- `admin-movies-conflict-dark-1440.png` — Movies two-tab edit showing `VERSION_CONFLICT` amber banner and **Reload** button.
- `admin-health-dlq-dark-1440.png` — System health listing all 12 replicas, 5 Redis Stream groups (pending `0`, lag `0`), and 1 DLQ entry with Replay/Discard actions.
- `my-bookings-390.png` — Phone `My bookings` (`390 px`): 2-line title wrap, stacked status badge + amount row, wrapping `"Complete payment · 4:51 left"`.
- `toast-phone-390.png` — Phone seat map (`390 px`) with `"You can pick up to 6 seats"` top full-width toast (`16 px` side/top margins).

## 10. Visual differences vs. design

1. **Admin sidebar theme button label & Shows modal theme:** `admin-shows-overlap-dark-1440.png` was captured while the browser theme defaulted to light mode (the inline `SHOW_OVERLAP` error is clearly legible). Both dark and light themes were verified on `admin-overview-{dark,light}-1440.png`.
2. **Overview conflict chart column labels:** All 32 minute columns fit across the card width without horizontal scrolling; labels render every 4th minute plus the first, last, and peak columns (e.g. `22, 26, 30, 34, 38, 42, 46, 47, 50, 53`) so labels never collide.
3. **Overview `Services` panel:** Displays real per-group replica counts and live latency alongside `payment-worker`'s reconciliation repair count (`1 repair total`), matching the live cluster state rather than static design placeholders.
4. **Demo ADR links:** `VITE_REPO_URL` is not set in local Compose, so the ADR links in the `"How it works"` cards are intentionally hidden per Phase 10 spec.
5. **Demo KPI tiles on `390 px` phones:** `p95 latency` uses `text-2xl` (scaling up to `text-5xl` on `sm:+`) so 6-character values like `6787ms` stay comfortably inside the 2-column mobile grid.
