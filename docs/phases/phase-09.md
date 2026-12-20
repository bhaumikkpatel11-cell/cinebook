# Phase 09 — Realtime seats + background workers (expiry, reconciliation)

> Read `docs/spec/00-project-spec.md` fully first. **The spec changed:** replace your copy
> (section 3 ports table: realtime-service and the two worker roles; section 9 rewritten).

## Goal
1. **Part 0:** finish the Phase 08 follow-ups (payment-service failover, UI polish, arm64 builds).
2. **realtime-service** (2 instances): live seat updates and a real viewer count, via Socket.IO + Redis adapter.
3. **Live seat map** in the browser: other people's holds appear in under a second; the "Live · N people"
   badge and the "live feed" box from the design, now with real data.
4. **Expiry worker** (`booking-worker`, 2 instances): expires abandoned holds every few seconds, safely in parallel.
5. **Reconciliation worker** (`payment-worker`): repairs anything the saga missed (lost webhooks,
   stuck payments, money without a confirmed booking).
6. The `lost` payment scenario in the checkout UI, recovered by reconciliation.

## Files this phase OWNS
```
/services/realtime-service/**
/services/booking-service/src/workers/**            (new)
/services/booking-service/tests/workers.integration.test.ts   (new)
/services/payment-service/src/workers/**            (new)
/services/payment-service/tests/reconcile.integration.test.ts (new)
/services/gateway/src/routes.d/realtime.routes.ts
/apps/web/src/lib/realtime/**
/infra/compose/60-realtime-workers.yml
/docs/adr/0012-realtime-socketio-redis-adapter.md
/docs/adr/0013-workers-skip-locked-and-reconciliation.md
/reports/phase-09-report.md
/reports/phase-09-screens/**
/pnpm-lock.yaml                         (through pnpm only)
```
### Grants (only these, only as described)
```
# Part 0
/services/payment-service/src/config.ts                  0.1 BOOKING_URL list
/services/payment-service/src/services/payment.service.ts 0.1 use httpClient
/infra/compose/50-payments.yml                           0.1 BOOKING_URL list for payment-service
/services/*/Dockerfile, /apps/web/Dockerfile             0.2 build concurrency only
/apps/web/src/features/checkout/**                       0.3 + Part E
/apps/web/src/features/bookings/**                       0.3
/apps/web/src/app/layout/Header.tsx, NavLinks.tsx         0.3 (phone header wrapping only)
# Main work
/services/booking-service/src/main.ts                    ROLE=api|worker|all
/services/payment-service/src/main.ts                    ROLE=api|worker|all
/services/payment-service/src/app.ts                     only if the shared webhook-apply function must move
/services/payment-service/src/webhooks/**                extract the apply-transition function for reuse
/services/mock-payment-provider/src/app.ts (+ test)      GET /v1/intents?reference=
/packages/events/src/consumer.ts (+ its tests)           optional inbox (no DB) mode
/services/gateway/src/app.ts (+ integration test)       WebSocket upgrade proxying
/apps/web/src/features/seats/**                          live updates, badge, live feed
/apps/web/vite.config.ts                                 only if the /socket.io proxy needs a fix
```

---

## Part 0 — Phase 08 follow-ups
### 0.1 payment-service fails over across booking replicas
(My mistake in Phase 08: these files weren't granted.) Accept a comma-separated `BOOKING_URL` in
`config.ts`, use `@cinebook/http`'s `httpClient` instead of raw `fetch` in `payment.service.ts`, and set all 3
replicas in `50-payments.yml`. Live check: stop booking-1 → `POST /api/payments` still succeeds.

### 0.2 arm64 builds on this laptop
In every Dockerfile, run `turbo run build --concurrency=1` inside the image build (QEMU-emulated arm64 ran
out of memory with parallel `tsc`). Nothing else changes.

### 0.3 UI polish
- Checkout: fix the `color-contrast` issue (Lighthouse Accessibility 96 → 100); refetch the booking when the
  flow reaches a final state so the system box never shows a stale `PENDING`; clear the stored active hold
  (`cb-active-hold`) when checkout ends declined, expired or confirmed.
- Ticket at 390 px: "Download PDF" and "Add to calendar" never wrap to two lines (stack the buttons full-width).
- Shell header at 390 px: the avatar never drops below the nav links (compact menu or icon row; keep 44 px targets).
- My bookings and ticket: a PENDING booking whose `expiresAt` has passed shows **"Expired"** (amber), not
  "0:00 left", even before the worker runs.

---

## Part A — `@cinebook/events` inbox-less mode (granted `consumer.ts`)
Make `pool` optional. Without a pool, the consumer acks after the handler succeeds with no `processed_events`
dedupe (for handlers whose effects are harmless to repeat, like broadcasting a seat update). Default behaviour
is unchanged; add one test.

---

## Part B — realtime-service (port 4007, 2 instances, Redis only)
- Socket.IO 4 server with `@socket.io/redis-adapter` (two separate ioredis clients for pub/sub).
  `transports: ['websocket']`, path `/socket.io`.
- **Auth:** optional. The client may send the access token in `auth.token`; verify it with the auth JWKS
  (same issuer/audience as the gateway) to attach `userId`. Anonymous viewers are allowed.
- **Rooms:** client emits `show:join { showId }` (Zod-validated UUID; max 3 rooms per socket) and `show:leave`.
- **Consumer:** group `realtime` on `stream:booking`, inbox-less mode. Map events to room broadcasts:
  `booking.held` → `seat.locked`; `booking.released|expired|failed|cancelled` → `seat.released`;
  `booking.confirmed` → `seat.booked`. Payload `{ showId, seats, at }`; **never** include user ids or booking ids.
- **Viewers:** after each join/leave/disconnect, compute the room size across all instances
  (`io.in(room).fetchSockets()` through the adapter, throttled to at most once per second per room) and emit
  `show.viewers { showId, count }`.
- Limits: max 2,000 connections per instance, payload size cap, per-socket event rate limit (20/s); invalid
  messages are ignored and logged.
- Health: `/health/live`, `/health/ready` (Redis + consumer running). Graceful shutdown closes sockets with a
  reconnect hint.
- `realtime.routes.ts`: `/socket.io` prefix, `ws: true`, `auth: 'public'`,
  `target: 'SERVICE_REALTIME_URL'`, `targetDefault: 'http://localhost:4007'`.
- **Gateway WebSocket proxying** (granted `app.ts`): handle `upgrade` events for `ws: true` routes, round-robin
  across the upstream list, apply the global per-IP rate limit at the handshake, strip spoofable headers, and
  forward `x-request-id`. Add an integration test: a client connects through the gateway, joins a room and
  receives a broadcast.

---

## Part C — Live seat map (web)
- `lib/realtime/socket.ts`: one shared Socket.IO client (`transports: ['websocket']`, path `/socket.io`, sends
  the access token if signed in), with exponential-backoff reconnects.
- `lib/realtime/useSeatSocket(showId)`: joins the room; applies `seat.locked`, `seat.released` and `seat.booked`
  directly to the seat-state query cache (TanStack Query `setQueryData`); returns `{ connected, viewers, feed }`
  where `feed` holds the last 5 events. On reconnect → refetch seat state. While connected, the 5 s polling
  becomes a 30 s safety refetch; while disconnected it goes back to 5 s.
- Seat page (granted `features/seats`):
  - Header badge from the design: blinking green dot + "Live · N people on this show" (real count; while
    disconnected show "Reconnecting…" in muted color instead).
  - The dashed "live feed" box from the design below the summary panel: monospace lines like
    `18:02:11 seat.locked F9 F10` (local time, last 5).
  - When a seat the user has **selected** (not yet held) gets locked by someone else → deselect + the existing
    "just taken" toast and shake, immediately.
  - Seats changing state animate: newly locked seats fade into the amber pulse; released seats fade back.

---

## Part D — Workers
### D.1 Expiry worker (`booking-service/src/workers/expiry.ts`, run with `ROLE=worker`)
- Every 5 s: one transaction:
  `SELECT id FROM bookings WHERE status = 'PENDING' AND expires_at < now() ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED`,
  then for those rows: status `EXPIRED`, `close_reason = 'HOLD_EXPIRED'`, seats inactive, one outbox
  `booking.expired` per booking. After commit, release their Redis seat keys.
- Multiple workers run in parallel without waiting on each other (SKIP LOCKED). Jitter the interval.
- Redis counters: `metrics:booking:expired_total` and per-minute buckets (used by the admin dashboard in Phase 10).

### D.2 Reconciliation worker (`payment-service/src/workers/reconcile.ts`, run with `ROLE=worker`)
Runs every 15 s under a Redis lock (`lock:reconcile`, one runner at a time). Each pass, each rule limited to 100 rows:
1. **Stuck PROCESSING** (> 30 s since update): `GET /v1/intents/:providerRef` → if `succeeded`/`failed`, apply the
   **same transition code as the webhook** (extract it into `src/webhooks/apply.ts` and reuse) with the synthetic
   event id `recon:<paymentId>:<status>`, so a late real webhook is still deduped correctly.
2. **Stuck CREATED** (> 2 min; crash between insert and the provider call): look up the intent by reference
   (`GET /v1/intents?reference=<paymentId>`, add this to the mock provider) → found → set PROCESSING + `provider_ref`
   and let rule 1 continue; not found → FAILED (`failure_reason = 'NEVER_SUBMITTED'`) + outbox `payment.failed`.
3. **Money without a ticket** (SUCCEEDED > 2 min, no refund): check `/internal/bookings/:id` → booking EXPIRED, FAILED or
   CANCELLED → start the refund path (same code as the `booking.late_payment` handler); booking still PENDING and not
   expired → re-emit `payment.succeeded` (new outbox row) to re-drive the saga.
4. **Ticket without money** (booking CONFIRMED but no SUCCEEDED/REFUND* payment): never repair automatically; log an
   error and increment `metrics:payment:anomalies` (shown on the admin dashboard).
Counters: `metrics:payment:reconciled:<rule>` in Redis. Every repair logs `{ rule, paymentId, bookingId, action }`.

### Compose — `60-realtime-workers.yml`
`realtime-1`, `realtime-2` (gateway env `SERVICE_REALTIME_URL` lists both), `booking-worker-1`, `booking-worker-2`
(booking image, `ROLE=worker`), `payment-worker` (payment image, `ROLE=worker`). The API containers keep
`ROLE=api` (set it explicitly in this file through `environment` overrides for booking-1/2/3 and payment-service).
All under `profiles: ["app"]` with healthchecks.

---

## Part E — Checkout: the `lost` scenario (granted `features/checkout`)
Add a 5th radio option: `lost` "Lost confirmation — the provider never tells us; our reconciliation job recovers
it within about a minute". For this scenario the processing list adds a step "Recovering via reconciliation…" after
30 s, and the polling limit becomes 120 s (other scenarios keep 45 s).

---

## Part F — Tests
**realtime-service (Testcontainers Redis):**
1. Two server instances; client A on instance 1 and client B on instance 2 join the same room; a `booking.held`
   event is consumed (by either instance) → **both** clients receive `seat.locked` with only `{ showId, seats, at }`.
2. Viewer count across instances is correct after joins and disconnects.
3. Invalid `show:join` payloads are ignored; a 4th room is refused; the per-socket rate limit works.
4. An expired token → still connected as anonymous.
**gateway:** WebSocket through the gateway reaches an upstream and receives a broadcast; a stopped upstream is skipped.
**booking workers (Testcontainers):**
5. 500 expired PENDING bookings, **2 workers in parallel** → each expired exactly once (`booking.expired` outbox rows = 500),
   no deadlocks, all seats inactive, Redis keys gone, completes in < 10 s.
6. A worker never expires a booking that is confirmed in the same instant (run `confirm` and the worker concurrently 100×:
   exactly one final state each, as in Phase 05 test 13).
**reconciliation (Testcontainers + in-process provider/booking):**
7. `lost` scenario → booking CONFIRMED within one reconciliation pass after the 30 s threshold (use short thresholds in tests).
8. A real webhook arriving **after** reconciliation already applied the result → recorded as a duplicate, no second event.
9. Stuck CREATED with no intent → FAILED + `payment.failed` → booking FAILED; with an intent → continues to SUCCEEDED.
10. SUCCEEDED payment + EXPIRED booking → refund → REFUNDED. SUCCEEDED + PENDING-not-expired booking → `payment.succeeded` re-emitted → CONFIRMED.
11. CONFIRMED booking without payment → anomaly counter incremented, nothing changed.
12. Two reconcile workers → only one runs per pass (lock).
**web:**
13. `useSeatSocket` applies locked/released/booked to the cache; a selected seat locked by someone else is deselected with the toast.
14. Badge shows the viewer count; disconnected → "Reconnecting…" and polling back at 5 s; reconnect → refetch.
15. The live feed keeps the last 5 events, newest first.
16. Checkout `lost` → recovery step appears after 30 s; 120 s polling limit.
17. Part 0.3: expired PENDING shows "Expired"; the stored hold is cleared on final states.

---

## Part G — ADRs
- `0012-realtime-socketio-redis-adapter.md`: why one consumer group + adapter broadcast, why WebSocket-only (no sticky
  sessions behind a round-robin gateway), why events carry no user data, refetch-on-reconnect, what happens when
  realtime is down (polling fallback; booking correctness never depends on realtime).
- `0013-workers-skip-locked-and-reconciliation.md`: lazy expiry + worker (belt and braces), SKIP LOCKED for parallel
  workers, reconciliation as the safety net for at-least-once systems, the 4 rules and why rule 4 is never auto-repaired.

---

## Acceptance criteria (run every one; paste results in the report)
1. Part 0: stop booking-1 → `POST /api/payments` → 201 (paste); Lighthouse checkout Accessibility 100; arm64
   `docker buildx` for booking-service and web now succeeds on this laptop (or say clearly that it still fails and why).
2. `pnpm format:check`, `pnpm check`, `pnpm test:integration` pass for the whole repo.
3. Compose: every container healthy (paste the list, about 18 containers).
4. **Live seats, measured:** two browser contexts on the same show (one per realtime instance; show which instance each
   is on from the logs). Context A holds 2 seats → time until context B shows them amber (**target < 1 s**; paste 5
   measurements). The badge shows "Live · 2 people on this show". A releases → B updates.
5. **Realtime failover:** `docker stop realtime-1` → the clients on it reconnect to realtime-2 within a few seconds, refetch,
   and keep receiving events.
6. **Expiry:** with `HOLD_TTL_SEC=20` on booking-1/2/3 (temporary env), hold seats in A and wait → within ~25 s the
   booking is EXPIRED, B sees the seats free, and My bookings shows "Expired". Paste which booking-worker did it.
7. **Lost payment:** pay with `lost` in the browser → the checkout shows the recovery step and then the ticket; paste the
   reconcile log line `{ rule: 1, ... }` and the total time.
8. Stream health: `XINFO GROUPS` for both streams (pending 0), `XLEN stream:dlq` = 0.
9. Screenshots in `reports/phase-09-screens/`: seat page with the live badge + live feed (dark + light), two windows side
   by side showing the same seats amber, checkout `lost` recovery step, My bookings showing "Expired", ticket and header at 390 px.
10. `./scripts/dev.sh down`; `git status --porcelain` shows only owned or granted files.

## Report
Write `reports/phase-09-report.md` using the spec's section 12 template, plus
**"10. Visual differences vs. design"**.
