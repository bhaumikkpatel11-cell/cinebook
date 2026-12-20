# Phase 10 — Admin dashboard + live System demo (+ Phase 09 follow-ups)

> Read `docs/spec/00-project-spec.md` fully first. **The spec changed slightly:** replace your copy.
> Section 4's table now allows any phase to run `pnpm add`/`pnpm remove` on a package it works in
> (this makes Phase 09's `socket.io-client` addition officially fine).
> Match the approved **Admin** and **System demo** screens in `docs/design/`.

## Goal
1. **Part 0:** Phase 09 follow-ups (GET timeout failover, reconciliation rule 4 completeness, phone polish, amber text contrast).
2. **Admin dashboard** (`/admin`, ADMIN only): real KPIs, the lock-conflict dot chart, service and stream health,
   today's shows with occupancy and revenue, and management of shows, movies, theaters/screens, bookings and the
   dead-letter queue.
3. **System demo** (`/demo`, public): "1,000 USERS. ONE SEAT." A visitor presses Run and watches a real race through
   the real booking code across the 3 replicas, with exactly one winner. Also with Redis switched off for the run.

## Files this phase OWNS
```
/apps/web/src/features/admin/**
/apps/web/src/features/demo/**
/services/booking-service/src/admin/**          (new)
/services/booking-service/src/demo/**           (new)
/services/booking-service/tests/admin.integration.test.ts   (new)
/services/booking-service/tests/demo.integration.test.ts    (new)
/services/payment-service/src/admin/**          (new)
/services/payment-service/tests/admin.integration.test.ts   (new)
/services/gateway/src/routes.d/admin.routes.ts
/services/gateway/src/routes.d/demo.routes.ts
/docs/adr/0014-live-race-demo-harness.md
/reports/phase-10-report.md
/reports/phase-10-screens/**
```
### Grants (only these, only as described)
```
# Part 0
/packages/http/src/client.ts (+ test)                       0.1
/services/booking-service/src/app.ts                        0.2 internal list endpoint + mount admin/demo routers
/services/payment-service/src/workers/reconcile.ts (+ its integration test)   0.2
/apps/web/src/features/bookings/BookingsListPanel.tsx       0.3
/apps/web/src/design/components/Toast.tsx                   0.3
/apps/web/src/design/components/StatusBadge.tsx             0.4
/apps/web/src/design/tokens.css                             0.4 (add tokens only)
# Main work
/services/booking-service/src/catalog/client.ts             demo show support
/services/booking-service/src/main.ts                       start demo/admin pieces if needed
/services/payment-service/src/app.ts                        mount admin router
/services/catalog-service/src/routes/catalog.routes.ts      admin list endpoints
/services/catalog-service/src/controllers/catalog.controller.ts
/services/catalog-service/src/repositories/catalog.repository.ts
/services/catalog-service/tests/catalog.integration.test.ts (add tests)
/services/gateway/src/app.ts                                only if /api/admin/health needs replica + stream details
/infra/compose/*.yml                                        only env vars this phase needs (list them in the report)
```

---

## Part 0 — Phase 09 follow-ups
### 0.1 GET failover on timeouts
In `httpClient`, a GET that times out (`TimeoutError`/`AbortError`) before any response byte also moves on to the next
base URL (GET is safe to repeat). Non-GET requests keep the current rule (connect errors only). Test with one URL that
accepts the connection but never answers.

### 0.2 Reconciliation rule 4 sees every confirmed booking
Add `GET /internal/bookings?status=CONFIRMED&updatedSince=<iso>&cursor=&limit=100` to booking-service (internal token),
and make rule 4 page through it so a CONFIRMED booking with **no payment row at all** is also reported. Update its test.

### 0.3 Phone polish
- My bookings rows below 640 px: title on up to 2 lines (no single-word truncation like "MONSOON P…"); status badge and
  amount on their own row under the text; "Complete payment · 3:12 left" fully visible.
- Toasts below 640 px: show at the **top**, full width minus 16 px margins, never covering primary content or buttons;
  auto-dismiss after 4 s; still announced via `aria-live`.

### 0.4 Amber text contrast in light mode
Add an `amber-ink` token (dark: same as `amber`; light: `#7D5200`) for amber **text**, and use it in `StatusBadge`
(EXPIRED) and anywhere amber is used as small text. Amber fills (seats, chips) stay unchanged.

---

## Part A — Admin backend
All admin endpoints require role ADMIN (via `trustInternal` + `requireRole('ADMIN')`) and are reached through
`admin.routes.ts` (`auth: 'admin'`).

### booking-service `src/admin/`
- `GET /admin/stats` → `{ bookingsToday, ticketsToday, activeHolds, holdsOk, holdConflicts, redisConflicts, dbConflicts,
  redisBypassed, idemReplays, expiredToday, outboxLagMs }` (today = Asia/Kolkata day; counters from the Redis metrics
  written since Phase 05/09; never fail if a counter is missing).
- `GET /admin/stats/conflicts?minutes=32` → per-minute lock-conflict counts from the Redis buckets (zeros filled in).
- `GET /admin/system/streams` → for `stream:booking` and `stream:payment`: length and per-group
  `{ consumers, pending, lag }`; plus `dlqLength` and the 20 newest DLQ entries (id, stream, group, error, event type,
  occurredAt — **no** user ids or emails).
- `POST /admin/system/dlq/:id/replay` → re-`XADD` the original event to its stream (same `eventId`, so the inbox dedupes
  if it was actually processed) and `XDEL` it from the DLQ. `DELETE /admin/system/dlq/:id` → discard. Audit-log both.
- `GET /admin/shows/stats?showIds=…` (max 100) → per show `{ sold, held, revenuePaise }`.
- `GET /admin/bookings?status=&showId=&q=<booking id prefix>&cursor=` → keyset list for the admin table.
- `GET /internal/shows/:id/active-count` → `{ confirmed, pending }` (used by catalog before cancelling a show).

### payment-service `src/admin/`
- `GET /admin/stats` → `{ revenueTodayPaise, refundsTodayPaise, paymentsToday: { succeeded, failed, refunded },
  reconciled: { rule1, rule2, rule3 }, anomalies }`.

### catalog-service (granted files)
- `GET /admin/shows?date=&theaterId=&cursor=` and `GET /admin/movies?cursor=` and `GET /admin/theaters` (with screens) for
  the admin tables.
- Cancelling a show (`DELETE /admin/shows/:id`) first asks booking `GET /internal/shows/:id/active-count`; if anything is
  confirmed or pending → 409 `SHOW_HAS_BOOKINGS` (refund-on-show-cancel is out of scope; say so in the UI).
- Tests for the list endpoints and the cancel guard.

### Gateway
`/api/admin/health` must report per-replica status (booking-1/2/3, realtime-1/2, workers through their health ports) with
latency. Extend it only if it doesn't already.

---

## Part B — Admin UI (`/admin`, `features/admin`, `layout: 'bare'`, `RequireRole ADMIN`)
A signed-in USER visiting `/admin` sees a dot-style "403 · ADMINS ONLY" page; anonymous → login.
Nav item "Admin" (`auth: 'admin'`). Match the design: left sidebar (dot logo + "ADMIN", menu, theme switch at the
bottom), content on the right. Refresh every 5 s while visible (pause when hidden).

1. **Overview** (as in the design):
   - KPI tiles in Doto: Bookings today, Revenue today (₹, compact Indian format like ₹7.9L), Active seat holds
     ("5 min TTL each"), Event stream lag (max consumer lag, with "dead-letter: N" underneath).
   - **"Seat lock conflicts per minute"** `DotBarChart` over the last 32 minutes (cyan → amber → red thresholds), with
     "peak N" and an `aria-label` summary.
   - **Services** list: green/amber/red dot per service and replica with latency (from `/api/admin/health`).
   - **Today's shows** table: Movie, Theater · Screen, Time, Occupancy (10-dot bar + %), Active holds, Revenue.
     Wide tables scroll horizontally inside their card.
2. **Shows:** date picker + theater filter, table, "+ New show" form (movie, screen, date, time, format, language) →
   `SHOW_OVERLAP` shown inline on the time field with the conflicting show's time; cancel with confirmation
   (`SHOW_HAS_BOOKINGS` explained).
3. **Movies:** table; edit form for title, overview, status, runtime, genres. On `VERSION_CONFLICT` show
   "Someone else changed this movie. Reload to see their changes." with a Reload button (never silently overwrite).
4. **Theaters & screens:** read-only list; selecting a screen shows a **read-only `SeatMap` preview** of its layout with
   tier prices and capacity.
5. **Bookings:** filters (status, show, booking id prefix), table with status badges and amounts, row → detail drawer
   (seats, payment status, timeline of events if available). No user emails shown.
6. **System health:** services table (per replica), streams table (groups, consumers, pending, lag), DLQ list with
   **Replay** and **Discard** (confirmation modal; disabled while a request is in flight).

---

## Part C — System demo (`/demo`, public, `features/demo` + booking `src/demo/`)
### Backend (booking-service `src/demo/`, ADR 0014)
- **Demo show:** a fixed `DEMO_SHOW_ID` (uuid constant in contracts or config) that the booking show-info loader
  (granted `catalog/client.ts`) answers locally with a fixed standard layout, status SCHEDULED, starts 30 days from now.
  It never appears in catalog listings. Seat under test: `E7`.
- `POST /demo/race { n: 100 | 500 | 1000, mode: 'normal' | 'redis-off' }` (public, through `demo.routes.ts` with rate limit
  3/min/IP) → 202 `{ runId }`. Only one run at a time cluster-wide (`SET lock:demo-race NX PX 120000`) → else 409 `DEMO_BUSY`
  with the running `runId`.
- A run:
  1. **Reset:** mark every PENDING/CONFIRMED demo booking `CANCELLED` (`close_reason = 'DEMO_RESET'`), deactivate their seats,
     delete the demo Redis seat keys. No outbox events for the demo show (keep the streams clean; document it).
  2. Create N synthetic user ids, then fire N concurrent `POST /bookings/hold` requests for `E7` through the **real HTTP
     path** spread round-robin across the 3 replicas' internal URLs (`BOOKING_URL` list), each with its own
     Idempotency-Key and internal identity headers (internal token). `mode: 'redis-off'` sends a header (internal token
     required) that makes the hold handler skip the Redis pre-check and Lua lock **for this request only**, so the
     database alone decides.
  3. Record each response as it arrives (order of completion, status, latency, `x-served-by`) into a Redis hash/list for the run
     (TTL 1 h).
  4. **Verify:** count active `booking_seats` rows for (demo show, E7) → must be exactly 1.
- `GET /demo/race/:runId?since=<index>` (public) → `{ status: 'running' | 'done', n, mode, results: [{ i, status, ms, servedBy }]
  (only new ones since the index), summary: { success, conflicts, other, doubleBookings, p50, p95, p99, durationMs,
  servedBy: { booking-1: …, … }, activeRowsForSeat } }`. Never returns user ids or booking ids except the winner's short code.
- Metrics from demo runs are kept out of the admin KPIs (separate keys) so the dashboard isn't polluted.

### Frontend (match the design)
- Header nav item "Live demo" (public).
- Left: "LIVE CONCURRENCY TEST", Doto "1,000 USERS. ONE SEAT." (the number follows the selected size), the explanation
  sentence, segmented control **100 / 500 / 1,000**, a toggle **"Turn Redis off for this run"** with a one-line explanation,
  and the green **Run test** button (disabled while running; `DEMO_BUSY` → "Someone else is running the demo — watching
  their run" and the page follows that run).
- Stat tiles: Got the seat (green), Rejected (409) (red), Double bookings (always shown; must be 0), p95 latency.
- `RaceGrid`: N dots filling **in completion order** as results stream in (poll every 250 ms with `since`), winner green with
  the jelly, rejections red-dim; waiting dots grey. No more than one React update per animation frame (batch results).
- Terminal "request log" panel like the design, built from real data: the command line, `POST /bookings/hold seat=E7 × N`,
  the mode, "→ 201 CREATED (served by booking-2)", "→ 409 SEAT_TAKEN × 999", served-by split, "active rows for E7: 1",
  "✓ exactly one booking for E7".
- Below: a short "How it works" with 3 layers (Redis lock → Postgres partial unique index → row locks) and links to the
  ADRs (use `VITE_REPO_URL` when set, otherwise hide the links).
- Reduced motion: dots appear without animation.

---

## Part D — Tests
**Backend (Testcontainers):**
1. Admin stats counts match seeded data; missing Redis counters → zeros, never 500.
2. Conflicts endpoint returns 32 buckets with zeros filled in.
3. Streams endpoint reports pending/lag; DLQ replay re-adds the event and the inbox prevents double processing if it had
   already been handled; discard removes it.
4. Show stats and the catalog cancel guard (`SHOW_HAS_BOOKINGS`).
5. **Demo race n = 300 (normal)** → exactly 1 success, 299 conflicts, `activeRowsForSeat = 1`, results have every index once.
6. **Demo race n = 300 (`redis-off`)** → still exactly 1 success; Redis lock code was not used (metric or spy).
7. A second race while one runs → 409 `DEMO_BUSY`; after it ends, a new run resets and again ends with exactly 1 winner.
8. The redis-off header without the internal token is ignored.
9. Reconcile rule 4 detects a CONFIRMED booking with no payment row (0.2).
10. `httpClient` GET timeout failover (0.1).
**Web:**
11. `/admin` as USER → 403 page; as ADMIN → overview renders KPIs, chart and tables from MSW data.
12. Movie edit `VERSION_CONFLICT` → message + Reload; show create `SHOW_OVERLAP` → inline error.
13. DLQ replay asks for confirmation and calls the endpoint once.
14. Demo: Run → grid fills from streamed results (fake polling), stat tiles update, terminal lines appear, `DEMO_BUSY` follows the other run.
15. 0.3/0.4: phone booking rows layout; toast position on small screens; EXPIRED badge uses `amber-ink`.

---

## Acceptance criteria (run every one; paste results in the report)
1. `pnpm format:check`, `pnpm check`, `pnpm test:integration` pass for the whole repo.
2. Compose up, all containers healthy.
3. **Demo in the browser** at `http://localhost:3000/demo`: run 1,000 normal and 1,000 redis-off. Paste both summaries
   (success, conflicts, other, double bookings, p50/p95/p99, duration, served-by split, active rows for E7). Record a short
   screen video or an animated GIF of one run (`reports/phase-10-screens/demo-run.gif` or `.mp4`) — this goes on the README.
4. **Admin in the browser** as the seeded admin: overview shows real numbers that change after you make a booking in
   another window; the conflict chart shows the spike from the demo runs (or explain why demo runs are excluded and show
   a spike created with `race.ts` instead); create an overlapping show → inline error; edit a movie in two tabs → the second
   save shows the conflict message; push one event to the DLQ (for example stop notification-service's SMTP target or use a
   test-only bad event) → it appears in System health → Replay → processed.
5. As the demo USER, `/admin` → 403 page.
6. Lighthouse desktop for `/demo` and `/admin`: Performance and Accessibility.
7. Screenshots in `reports/phase-10-screens/`: admin overview dark + light, shows management with the overlap error, movie
   version conflict, system health with a DLQ entry, demo before a run and after a run (dark + light), demo at 390 px,
   My bookings at 390 px (0.3), the toast on a phone (0.3). List differences from the design.
8. `./scripts/dev.sh down`; `git status --porcelain` shows only owned or granted files.

## Report
Write `reports/phase-10-report.md` using the spec's section 12 template, plus
**"10. Visual differences vs. design"**.
