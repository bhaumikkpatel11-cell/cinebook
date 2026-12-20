# Phase 06 — Seat selection UI (+ Phase 05 follow-ups)

> Read `docs/spec/00-project-spec.md` fully first. **The spec's phase plan (section 11) changed:**
> the old Phase 7 was split, so the project now has 11 phases. Replace your copy of the spec.
> Match the approved "Seat selection" screen in `docs/design/` closely.

## Goal
1. **Part 0:** fix the follow-ups from the Phase 05 report (explicitly granted below):
   faster rejection under a stampede, clean gateway failover, configurable rate limits,
   and less flaky parallel integration tests.
2. **Seat selection page** (`/shows/:showId/seats`): the dot-matrix seat map with jelly seats,
   keyboard navigation, the hold flow (Idempotency-Key, conflicts, existing holds), the hold
   panel with the server-synced timer, release, and the "hold expired" state.
3. **Availability colors** on the Movie page showtime chips.

Checkout, payment, ticket and my-bookings pages come in Phase 8. In this phase, "Continue to
payment" links to `/checkout/:bookingId` (it shows the 404 page until Phase 8; that's expected).

## Files this phase OWNS
```
/apps/web/src/features/seats/**
/apps/web/src/lib/hold/**
/reports/phase-06-report.md
/reports/phase-06-screens/**
/pnpm-lock.yaml                         (through pnpm only)
```
### Part 0 grants (only these, only as described)
```
/services/booking-service/src/middleware/idempotency.ts
/services/booking-service/src/services/booking.service.ts
/services/booking-service/src/locks/seat-locks.ts
/services/booking-service/src/app.ts
/services/booking-service/tests/booking.integration.test.ts
/services/booking-service/scripts/race.ts
/services/gateway/src/app.ts
/services/gateway/src/routes.d/auth.routes.ts
/services/gateway/tests/gateway.integration.test.ts
/services/gateway/.env.example
/package.json                                        (root: test:integration script only)
/docs/adr/0006-seat-locking-redis-plus-db-constraint.md   (append a section)
/docs/adr/0008-idempotency-keys.md                        (append a section)
/apps/web/src/features/movie/MoviePage.tsx  (+ its test)  availability colors
```

---

## Part 0 — Phase 05 follow-ups

### 0.1 Reject a stampede before it reaches Postgres (booking-service)
In the Compose race, p50 latency was 4 s because the idempotency middleware inserts a row in
Postgres **before** the Redis fast path, so all 1,000 requests queued for DB connections.
Fix: before the idempotency claim, run a **non-authoritative Redis pre-check** (one `EXISTS`-style
Lua call over all requested `seat:{showId}:{code}` keys, with the same 200 ms timeout and fail-open).
If any seat is already locked → respond 409 `SEAT_TAKEN` immediately, **without** touching Postgres
and **without** storing an idempotency row.

Why this is still correct (put this in the ADRs): the pre-check has no side effects, so re-running a
rejected request is harmless; idempotency only has to protect requests that change state, and those
still go through the full idempotency + Redis lock + DB path. A retry with the same key after the seat
frees up is allowed to succeed.

The idempotency middleware must still replay a `COMPLETED` response first when the key already exists
(check order: existing completed key → replay; else pre-check; else claim key → hold).
One Postgres point-lookup for "existing key" is acceptable; measure whether it matters.

Tests (add to the integration suite):
- a pre-check rejection creates no `idempotency_keys` row and no DB booking work;
- after the winner releases, a request reusing a previously rejected key succeeds with 201;
- a completed key is still replayed even if the seats are now locked by someone else;
- re-run tests 2 and 3 and report the new duration; add the in-process p50/p95/p99 latency.

### 0.2 Clean gateway failover (gateway)
- Remove the `http-proxy-middleware` `timeout` option (it dropped the client socket before the
  upstream error arrived); keep `proxyTimeout: 3000`.
- When an upstream fails **before the request reached it** (`ECONNREFUSED`, `EAI_AGAIN`, `ENOTFOUND`,
  `EHOSTUNREACH`, `ECONNRESET` before any response byte), count it against that upstream's breaker and
  **retry once on the next healthy upstream** (safe for any method, since the first server never got the
  request). Other failures → clean JSON `502 BAD_GATEWAY` / `503 SERVICE_UNAVAILABLE` / `504 UPSTREAM_TIMEOUT`.
- The client must never see a dropped connection. Update the stopped-upstream integration test to assert
  **zero** client-visible errors (all 200) while one of three upstreams is down.

### 0.3 Configurable rate limits (gateway)
Read optional env vars, falling back to today's values: `GATEWAY_GLOBAL_RATE_LIMIT` (300/min/IP),
`AUTH_SIGNUP_RATE_LIMIT` (5/min/IP), `AUTH_LOGIN_RATE_LIMIT` (10/min/IP). Document them in
`services/gateway/.env.example`. Defaults must stay exactly as they are.

### 0.4 Race script through the gateway (booking-service)
Update `scripts/race.ts` so it creates or reuses a pool of N test users with a small concurrency
limit (for example 20 at a time), caching their tokens in a local gitignored file
(`services/booking-service/.race-users.json`; add the file to the service's ignore list inside the
script folder or confirm the root `.gitignore` already covers it — do not edit the root `.gitignore`).
Then fire N concurrent holds through **`http://localhost:8080`**.

### 0.5 Less flaky integration runs
Root `package.json`: run `test:integration` through Turborepo with `--concurrency=2`.

---

## Part A — Seat selection page (`apps/web/src/features/seats`)
### Route and data
- `routes.tsx`: `/shows/:showId/seats` (lazy). Viewing the map does not need sign-in; holding does.
- Data: `GET /api/shows/:showId` (catalog: movie, theater, screen, start time, layout, tier prices)
  and `GET /api/shows/:showId/seats` (booking). Until realtime arrives in Phase 9, refetch the seat
  state **every 5 s** while the tab is visible, and on window focus.
- Header like the design: back button (to the movie page), movie title in Doto, "theater · screen ·
  date · time", and the theme toggle. Do not show the design's "Live · 37 people on this show" badge
  (invented number); live indicators arrive in Phase 9.

### Seat map (`SeatMap.tsx`) — the visual centerpiece
- Dotted curved **screen** arc + "SCREEN" label at the top; rows from the layout with row letters on the
  left; aisles (from `aisleAfter`) as gaps; a tier label + price line above the first row of each tier;
  `SeatLegend` below.
- Uses the design system `Seat` (available / selected with **jelly** / held with pulse / sold with × /
  blocked hidden or shown as an empty slot, as the layout says). Selected seats show their number.
- **Your own held seats** (`mine`) render as selected.
- **Keyboard:** roving tabindex over the grid. Arrow keys move between seats (skipping aisles and
  blocked seats), Home/End go to the row's first/last seat, Space/Enter toggles. Visible focus ring.
- **Phones:** the map scrolls horizontally inside its card with the row letters sticky on the left,
  and the summary panel moves below the map. No seat smaller than 28 × 26 px.
- **Performance:** an IMAX layout has 300+ seats. `Seat` must be memoized with stable callbacks so
  toggling one seat re-renders only that seat (prove it with a test that counts renders, or with the
  React Profiler, and report the result).

### Selection state (`lib/hold/selection.ts`, Zustand)
- Selected seat codes per `showId`, kept in `sessionStorage` so a refresh keeps the selection.
- Max 6 (from the backend rule); trying to pick a 7th shows a toast "You can pick up to 6 seats".
- When the seat map refetch shows a selected seat is now held or booked by someone else, deselect it
  and show a toast.

### Summary panel (right column, like the design)
- "YOUR SEATS" chips (Doto), tier breakdown (for example "F7, F8 · Prime × 2"), and the **total** in Doto.
  The total is the sum of tier prices from the show data. **Do not add a convenience fee**: the backend
  has none, and the UI must never show a total the server won't charge. (The design showed a fee; this is
  a deliberate deviation. Note it in the report.)
- Primary button **"Hold seats"** (green, disabled with no selection). Under it, the note
  "Seats are held for 5 minutes. If you don't pay in time, they go back on sale."
- Anonymous user presses "Hold seats" → `/login?next=/shows/:showId/seats` (the selection survives).

### Hold flow (`lib/hold/useHold.ts`)
- One **Idempotency-Key per attempt**: create it with `crypto.randomUUID()` when the user presses the
  button, and reuse the same key if the request is retried after a network error or timeout. A new
  attempt (after changing the selection) gets a new key.
- `POST /api/bookings/hold` → **201**: store the active hold `{ bookingId, showId, seats, totalPaise,
  expiresAt, serverNow }` in `lib/hold/store.ts` (sessionStorage) and switch the panel to the **hold panel**.
- **409 `SEAT_TAKEN`**: deselect the taken seats, mark them held right away (before the refetch), play a
  short **shake** on them (Motion, 300 ms, off under reduced motion), toast "F7 was just taken. Pick
  another seat.", and refetch the seat state.
- **409 `ACTIVE_HOLD_EXISTS`**: load that booking (`GET /api/bookings/:id`) and show its hold panel
  with a note "You already have seats held for this show."
- **409 `BOOKING_CLOSED`** → "Booking for this show has closed." **429** → "Too many attempts. Try again
  in N s." (from `Retry-After`). Other errors → `ErrorState` toast with the request id.
- On page load, if the user has an active PENDING booking for this show (hold store, or
  `GET /api/me/bookings?status=upcoming` filtered to this show and status PENDING), show its hold panel.

### Hold panel
- `HoldTimer` with `expiresAt` + `serverNow` (skew-corrected), seat chips, total.
- **"Continue to payment"** → `/checkout/:bookingId` (Phase 8 builds that page).
- **"Release seats"** → `DELETE /api/bookings/:id/hold` → clear the hold and selection, refetch seats,
  toast "Seats released".
- **Expired state** (timer hits 0): replace the panel with "YOUR HOLD EXPIRED" (Doto), short copy
  "Those seats are back on sale.", and a **"Pick seats again"** button that clears the hold and refetches.

---

## Part B — Availability on the Movie page (granted `MoviePage.tsx`)
- After the shows load, call `GET /api/availability?showIds=…` (batch, max 50 per call), refetch every 30 s.
- Chip styles from the design: **plenty** = green outline, **filling fast** = amber fill, **sold out** =
  grey fill, disabled (not a link), with `aria-label` including the state. Show the full 3-item legend now.
- If the availability call fails, keep the chips in the "plenty" style (never block booking on it).
- Update the Movie page test to cover the three states.

---

## Part C — Tests (Vitest + Testing Library + MSW)
1. Seat map renders rows, aisles, tier labels and prices from a layout fixture; blocked seats are not focusable.
2. Keyboard: arrows move focus and skip aisles; Space toggles; Home/End work.
3. Selection limit (7th seat → toast, not selected); selection survives a re-render from sessionStorage.
4. Render count: toggling one seat re-renders only that seat (or report Profiler numbers).
5. Hold 201 → hold panel with the timer; total equals the sum of tier prices.
6. 409 `SEAT_TAKEN` → taken seats deselected and shown as held, toast shown, seat state refetched.
7. 409 `ACTIVE_HOLD_EXISTS` → existing booking's hold panel shown.
8. A network error then success → **the same Idempotency-Key** is sent both times.
9. Release → DELETE called, hold cleared, toast shown.
10. Timer reaching 0 → expired state; "Pick seats again" clears it.
11. Anonymous hold → redirect to `/login?next=…`, selection kept.
12. Movie page availability states (plenty / filling fast / sold out disabled).

---

## Acceptance criteria (run every one; paste results in the report)
1. Part 0: booking and gateway integration suites pass, including the new tests; paste the new
   numbers for tests 2 and 3 (duration and p50/p95/p99) next to the old ones (2.9 s / 3.8 s).
2. `pnpm format:check`, `pnpm check`, `pnpm test:integration` (now with concurrency 2) pass for the whole repo.
3. Compose stack up (`COMPOSE_PROFILES=app ./scripts/dev.sh up --build`), then:
   - Failover: `docker stop` one booking replica, make 30 calls through the gateway → **0 errors**.
   - Race through the gateway: run `race.ts` with N = 1000 (raise the limits for this run with the new
     env vars and say so) → exactly 1 success; paste successes, conflicts, other errors and p50/p95/p99,
     next to the old Phase 05 numbers (p50 4.0 s).
4. In the browser (`http://localhost:3000`, Compose): pick a show from a movie page (chips show
   availability), open the seat map, select 2 seats (jelly plays), hold them as the demo user, see the
   timer, reload the page (hold panel still shown), open the same show in a **second browser profile** as
   another user and try to hold one of those seats → conflict toast + shake, release in the first
   window → the second window shows the seats free within 5 s.
5. Screenshots in `reports/phase-06-screens/`: seat map dark + light at 1440 px (nothing selected and
   2 selected), hold panel with timer, conflict toast, expired state, seat map at 390 px, movie page with
   all three availability states (dark). For each, list differences from the design.
6. Lighthouse desktop on the seat page: Performance and Accessibility.
7. `./scripts/dev.sh down`; `git status --porcelain` shows only owned or granted files.

## Report
Write `reports/phase-06-report.md` using the spec's section 12 template, plus
**"10. Visual differences vs. design"**.
