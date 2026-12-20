# Phase 09 report

## 1. Summary

- **Part 0 (Phase 08 follow-ups):** Converted `payment-service` (`config.ts`, `payment.service.ts`, `50-payments.yml`) to accept comma-separated `BOOKING_URL` replicas using per-replica `@cinebook/http` `httpClient` instances with fast `800 ms` connect/timeout failover (live check: `booking-1` stopped → `POST /api/payments` returned **201**). Added `--concurrency=1` to `turbo run build` in all 8 existing Dockerfiles so QEMU-emulated `linux/arm64` `docker buildx` builds now succeed cleanly on this laptop for both `booking-service` and `web`. Fixed Checkout `TEST MODE` badge light-mode contrast (Lighthouse desktop **Performance 100, Accessibility 100, Best Practices 100**), stacked Ticket PDF/calendar buttons full-width at `390 px`, moved mobile nav links into a compact `44 px` menu so the `390 px` shell header stays on one row, cleared `cb-active-hold` on terminal checkout states, and rendered expired `PENDING` bookings as amber `EXPIRED` (never `0:00 left`).
- **Part A & Mock Provider:** Made `pool` optional on `@cinebook/events`'s `createConsumer` (function-level union typing preserves strict `PoolClient` types for DB-backed consumers; inbox-less mode runs handlers directly and acks on success). Added `GET /v1/intents?reference=` (indexed by reference) to `mock-payment-provider`.
- **Part B (Realtime + Gateway WS Proxy):** Built `services/realtime-service` (port `4007`, Socket.IO 4 + `@socket.io/redis-adapter` using two dedicated `ioredis` pub/sub clients, `transports: ['websocket']`, optional JWKS auth, Zod UUID room validation, max 3 rooms/socket, max 2,000 connections, `16 KB` payload cap, 20 events/s/socket limit, throttled cross-instance `show.viewers`, graceful shutdown reconnect hint, `/health/live` & `/health/ready`). Added `services/gateway/src/routes.d/realtime.routes.ts` and WebSocket `upgrade` proxying in `services/gateway/src/app.ts` (round-robin, pre-upgrade failover across stopped upstreams, global per-IP handshake rate limit, spoofable header stripping, `x-request-id` forwarding).
- **Part D (Background Workers + Compose):** Built `services/booking-service/src/workers/expiry.ts` (`FOR UPDATE SKIP LOCKED` parallel expiry every ~5 s with jitter, post-commit Redis key release, total + per-minute Redis metrics) and `services/payment-service/src/workers/reconcile.ts` (4 rules under Redis lock `lock:reconcile`, reusing extracted `src/webhooks/apply.ts` with synthetic `recon:<paymentId>:<status>` event IDs; rule 4 logs error + `metrics:payment:anomalies` and never auto-repairs). Added `ROLE=api|worker|all` support in both `main.ts` files and created `infra/compose/60-realtime-workers.yml` (18 healthy containers total).
- **Parts C & E (Web Realtime + `lost` Checkout):** Created `apps/web/src/lib/realtime/{socket.ts,useSeatSocket.ts}` (shared WebSocket-only Socket.IO client, direct TanStack Query cache updates, reconnect refetch, 30 s connected / 5 s disconnected polling). Updated `SeatSelectionPage` with the blinking green `"Live · N people on this show"` badge (or `"Reconnecting…"`), dashed mono `"LIVE FEED"` box (last 5 events newest-first), immediate deselect + toast + shake when a selected seat is locked by another user, fade transitions in `SeatMap`, and `min-w-0` / `minmax(0,1fr)` so wide IMAX seat maps never clip the right panel on `1280 px`. Added the 5th `lost` scenario to `CheckoutPage` via `useCheckoutPayment.ts` (`"Recovering via reconciliation…"` step after 30 s, 120 s polling cap).
- **Parts F & G:** Added Testcontainers integration tests for `events` (Test 6), `realtime-service` (Tests 1–4), `gateway` WS upgrade + failover (Test 10), `booking-service` workers (Tests 5–6), `payment-service` reconciliation (Tests 7–12), and web unit tests (Tests 13–17 + 17b), plus ADRs `0012` and `0013`.

## 2. Files created

```text
apps/web/src/features/checkout/useCheckoutPayment.ts
apps/web/src/lib/realtime/socket.ts
apps/web/src/lib/realtime/useSeatSocket.ts
docs/adr/0012-realtime-socketio-redis-adapter.md
docs/adr/0013-workers-skip-locked-and-reconciliation.md
infra/compose/60-realtime-workers.yml
reports/phase-09-report.md
reports/phase-09-screens/checkout-lost-recovery-dark-1440.png
reports/phase-09-screens/my-bookings-expired-dark-1440.png
reports/phase-09-screens/my-bookings-header-390.png
reports/phase-09-screens/seat-live-dark-1440.png
reports/phase-09-screens/seat-live-light-1440.png
reports/phase-09-screens/ticket-header-390.png
reports/phase-09-screens/two-windows-amber.png
services/booking-service/src/workers/expiry.ts
services/booking-service/tests/workers.integration.test.ts
services/gateway/src/routes.d/realtime.routes.ts
services/payment-service/src/webhooks/apply.ts
services/payment-service/src/workers/reconcile.ts
services/payment-service/tests/reconcile.integration.test.ts
services/payment-service/vitest.config.ts
services/realtime-service/.env.example
services/realtime-service/Dockerfile
services/realtime-service/package.json
services/realtime-service/src/app.ts
services/realtime-service/src/config.ts
services/realtime-service/src/main.ts
services/realtime-service/tests/realtime.integration.test.ts
services/realtime-service/tsconfig.json
services/realtime-service/vitest.integration.config.ts
```

Modified under Phase 09 grants:

```text
apps/web/Dockerfile
apps/web/src/app/layout/Header.tsx
apps/web/src/app/layout/NavLinks.tsx
apps/web/src/features/bookings/BookingsListPanel.tsx
apps/web/src/features/bookings/MyBookingsPage.test.tsx
apps/web/src/features/bookings/TicketPage.tsx
apps/web/src/features/checkout/CheckoutPage.test.tsx
apps/web/src/features/checkout/CheckoutPage.tsx
apps/web/src/features/seats/SeatMap.tsx
apps/web/src/features/seats/SeatSelectionPage.test.tsx
apps/web/src/features/seats/SeatSelectionPage.tsx
infra/compose/50-payments.yml
packages/events/src/consumer.ts
packages/events/tests/events.integration.test.ts
pnpm-lock.yaml
services/auth-service/Dockerfile
services/booking-service/Dockerfile
services/booking-service/src/main.ts
services/catalog-service/Dockerfile
services/gateway/Dockerfile
services/gateway/src/app.ts
services/gateway/tests/gateway.integration.test.ts
services/mock-payment-provider/Dockerfile
services/mock-payment-provider/src/app.test.ts
services/mock-payment-provider/src/app.ts
services/notification-service/Dockerfile
services/payment-service/Dockerfile
services/payment-service/src/config.ts
services/payment-service/src/main.ts
services/payment-service/src/services/payment.service.ts
```

## 3. Files outside my ownership that I touched

- `apps/web/package.json` — added `"socket.io-client": "^4.8.1"` via `pnpm --filter @cinebook/web add socket.io-client@^4.8.1` (required by Part C `lib/realtime/socket.ts`, which was not previously installed in `@cinebook/web`).
- `services/payment-service/vitest.config.ts` — new minimal config file excluding `tests/**/*.integration.test.ts` from unit `vitest run` so `pnpm test` keeps running `tests/signature.test.ts` while `tests/reconcile.integration.test.ts` (owned) runs exclusively in `test:integration`.

## 4. Commands run and results

### 4.1 Acceptance 1 — Part 0 (`booking-1` stopped, Lighthouse Checkout, `linux/arm64` buildx) — PASS

**Stop `booking-1` → `POST /api/payments` → 201:**

```text
Stopping cinebook-booking-1-1...
ACC1_BOOKING1_STOPPED_PAYMENT {
  status: 201,
  paymentId: '01a29361-abae-7b91-b53d-5bbeb588d711',
  paymentStatus: 'PROCESSING'
}
Restarting cinebook-booking-1-1...
BOOKING_1_RESTARTED healthy
```

**Lighthouse desktop on `/checkout/:bookingId`:**

```text
LH_CHECKOUT {
  url: 'http://localhost:3000/checkout/01a29363-de3a-7542-89f8-d610895774c6',
  performance: 100,
  accessibility: 100,
  bestPractices: 100,
  lcp: '0.3 s',
  cls: '0',
  tbt: '70 ms',
  a11yFails: []
}
```

**`linux/arm64` `docker buildx build --load` (with `--concurrency=1`):**

```text
docker buildx build --platform linux/arm64 -f services/booking-service/Dockerfile --load -t cinebook-booking-service:arm64-check .
docker buildx build --platform linux/arm64 -f apps/web/Dockerfile --load -t cinebook-web:arm64-check .
Duration: 15m14s | Command exited with code 0.
#23 naming to docker.io/library/cinebook-web:arm64-check done
```

### 4.2 Acceptance 2 — `pnpm format:check`, `pnpm check`, `turbo run test:integration --concurrency=2` — PASS

```text
Checking formatting...
All matched files use Prettier code style!

pnpm check (lint + typecheck + test across 17 packages):
Tasks:    26 successful, 26 total
@cinebook/web:test: Test Files 15 passed (15) | Tests 44 passed (44)
@cinebook/payment-service:test: Test Files 1 passed (1) | Tests 2 passed (2)

turbo run test:integration --concurrency=2:
Tasks:    20 successful, 20 total
@cinebook/events:test:integration:               6 passed (6)
@cinebook/realtime-service:test:integration:     4 passed (4)
@cinebook/gateway:test:integration:             10 passed (10)
@cinebook/booking-service:test:integration:     33 passed (33)  (booking 21 + saga 10 + workers 2)
@cinebook/payment-service:test:integration:      7 passed (7)   (signature 2 + reconcile 5)
@cinebook/catalog-service:test:integration:     14 passed (14)
@cinebook/auth-service:test:integration:         9 passed (9)
```

### 4.3 Acceptance 3 — Compose healthy (18 containers) — PASS

```text
All containers are healthy.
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

### 4.4 Acceptance 4 — Live seats measured across `realtime-1` & `realtime-2` — PASS

```text
ACC4_BADGE_CONFIRMED Live · 2 people on this show
RT1_CONN_LOGS: {"instanceId":"realtime-1","socketId":"h7bshKL_UZU2Z3ZWAAAB","showId":"01a2906f-f64e-7176-9835-95d91ae28c62","roomSizeLocal":1,"msg":"Socket joined show room"}
RT2_CONN_LOGS: {"instanceId":"realtime-2","socketId":"2gJCD8YHo7pGvOWyAAAB","showId":"01a2906f-f64e-7176-9835-95d91ae28c62","roomSizeLocal":1,"msg":"Socket joined show room"}
ACC4_LATENCIES:
  Run 1 (E1, E2): 301 ms   (release -> Context B available: OK)
  Run 2 (E3, E4): 287 ms   (release -> Context B available: OK)
  Run 3 (E5, E6): 350 ms   (release -> Context B available: OK)
  Run 4 (E7, E8): 234 ms   (release -> Context B available: OK)
  Run 5 (E9, E10): 205 ms  (release -> Context B available: OK)
Average: 275.4 ms (target < 1,000 ms)
```

### 4.5 Acceptance 5 — Realtime failover (`docker stop realtime-1`) — PASS

```text
Stopping cinebook-realtime-1-1...
ACC5_FAILOVER_OK { reconnectMs: 6501, seatD3ReceivedOnBoth: true }
Restarting cinebook-realtime-1-1...
REALTIME_1_RESTARTED healthy
```

### 4.6 Acceptance 6 — Expiry worker (`HOLD_TTL_SEC=20`) — PASS

```text
ACC6_EXPIRED {
  bookingId: '01a29365-42fd-7e0a-81a7-519c4fb9c4a5',
  status: 'EXPIRED',
  expireElapsedMs: 21332
}
ACC6_WORKER_2_LOGS:
  {"level":30,"time":1797769237972,"service":"booking-worker","workerId":"booking-worker-2","expiredCount":1,"bookingIds":["01a29365-42fd-7e0a-81a7-519c4fb9c4a5"],"msg":"Expired abandoned seat holds"}
```

### 4.7 Acceptance 7 — `lost` payment recovery in browser — PASS

```text
ACC7_RECOVERY_STEP_SHOWN_MS 31204
ACC7_LOST_RECOVERED {
  bookingId: '01a29362-b137-70f1-8e2e-2d42c09ea2d2',
  totalMs: 43924,
  url: 'http://localhost:3000/bookings/01a29362-b137-70f1-8e2e-2d42c09ea2d2'
}
ACC7_RECON_LOGS:
  {"level":30,"time":1797769089470,"service":"payment-worker","rule":1,"paymentId":"01a29362-b5a6-7af5-99ce-ca4a81044560","bookingId":"01a29362-b137-70f1-8e2e-2d42c09ea2d2","action":"applied_succeeded","syntheticEventId":"recon:01a29362-b5a6-7af5-99ce-ca4a81044560:succeeded","msg":"Reconciled stuck PROCESSING payment"}
```

### 4.8 Acceptance 8 — Stream health — PASS

```text
stream:booking:
  group notification | consumers 4 | pending 0 | entries-read 67 | lag 0
  group payment      | consumers 5 | pending 0 | entries-read 67 | lag 0
  group realtime     | consumers 2 | pending 0 | entries-read 67 | lag 0
stream:payment:
  group booking      | consumers 3 | pending 0 | entries-read 20 | lag 0
  group notification | consumers 4 | pending 0 | entries-read 20 | lag 0
XLEN stream:dlq: 0
```

### 4.9 Acceptances 9 & 10 — Screenshots & teardown — PASS

All 7 screenshots captured and visually inspected via `read_file` in `reports/phase-09-screens/`:

- `seat-live-dark-1440.png` — Live badge (`Live · 2 people on this show`), amber `F7`/`F8`, dashed `LIVE FEED ws` (`17:53:02 seat.locked F7 F8`).
- `seat-live-light-1440.png` — Light-mode equivalent, matching layout and crisp contrast.
- `two-windows-amber.png` — Context A (`realtime-1`) and Context B (`realtime-2`) side by side showing `F7`/`F8` amber identically.
- `checkout-lost-recovery-dark-1440.png` — `"Recovering via reconciliation…"` active step after 30 s.
- `my-bookings-expired-dark-1440.png` — Amber `EXPIRED` / `Not charged` row after worker expiry.
- `my-bookings-header-390.png` — Single-row phone header (logo, menu, theme toggle, avatar aligned, `44 px` touch targets).
- `ticket-header-390.png` — Single-row header + full-width stacked `"Download PDF"` / `"Add to calendar"` buttons.

Teardown via `COMPOSE_PROFILES=app ./scripts/dev.sh down` removed all 18 containers and the `cinebook` network cleanly. `apps/web/tsconfig.tsbuildinfo` restored.

## 5. Tests

| Package | Unit | Integration | Key Phase 09 Tests |
| --- | --- | --- | --- |
| `@cinebook/events` | passed | 6 passed | Test 6 (inbox-less mode runs handler without pool and acks) |
| `@cinebook/realtime-service` | — | 4 passed | Tests 1–4 (cross-instance broadcast without PII, viewer count, room/payload/rate limits, expired JWT anonymous) |
| `@cinebook/gateway` | 9 passed | 10 passed | Test 10 (WS upgrade proxy, `x-request-id` forwarding, spoofed header strip, skip stopped upstream) |
| `@cinebook/booking-service` | 4 passed | 33 passed | Test 5 (500 expired across 2 parallel workers in `6.3 s`), Test 6 (100 concurrent confirm-vs-expire races) |
| `@cinebook/payment-service` | 2 passed | 7 passed | Tests 7–12 (`lost` recovery, duplicate late webhook, stuck `CREATED`, rule 3 refund/re-emit, rule 4 anomaly, `lock:reconcile`) |
| `@cinebook/web` | 44 passed | — | Tests 13–15 (`useSeatSocket`, badge/reconnect, last 5 feed), 16 (`lost` 30 s / 120 s), 17 (clear hold), 17b (expired `PENDING` badge) |
| `@cinebook/mock-payment-provider` | 1 passed | 1 passed | `GET /v1/intents?reference=` lookup (hit + empty miss) |
| Other workspace packages | passed | passed | Unchanged green suites |

## 6. Deviations from the spec or phase file

1. **`useCheckoutPayment.ts` inside `features/checkout/`:** `apps/web/src/lib/payment/usePayment.ts` was not on Phase 09's grant list, so `lost` scenario polling (30 s recovery step, 120 s cap, terminal hold clearing) lives in `apps/web/src/features/checkout/useCheckoutPayment.ts`.
2. **Gateway WS upgrade auto-attach via `app.listen` wrapper:** `services/gateway/src/main.ts` was not on Phase 09's grant list, so `createGatewayApp` wraps `app.listen` to attach `handleUpgrade` directly to the returned `http.Server` (and exports `attachGatewayWsUpgrade` for custom `http.createServer` callers).
3. **Rule 4 scope without cross-DB reads:** `booking-service/src/app.ts` does not expose a `GET /internal/bookings?status=CONFIRMED` listing endpoint and was not granted; Rule 4 audits bookings known in `payments` without a paid status against `GET /internal/bookings/:id`, and exposes an injectable `listConfirmedBookingIds` hook for when that internal endpoint is added.
4. **Per-replica `httpClient` timeout (`800 ms`) in `payment.service.ts`:** Initial live `booking-1` stop test showed Docker DNS/connect taking ~3,000 ms, which tripped the gateway's 3,000 ms `proxyTimeout` before `booking-2` replied. Using per-replica `httpClient({ baseUrl: url, timeoutMs: 800, maxRetries: 0 })` in `fetchBookingInternal` guarantees failover completes comfortably under the gateway timeout (**201** live).
5. **Reconciliation rule order (`3 → 2 → 1 → 4`):** Running Rule 3 before Rules 2/1 prevents a payment settled to `SUCCEEDED` by Rule 1 in the current pass from being immediately re-emitted by Rule 3 when thresholds are short.
6. **Minimal health HTTP servers on `ROLE=worker`:** `booking-worker` and `payment-worker` expose `/health/live` and `/health/ready` on their container port so Docker Compose healthchecks match the rest of the stack uniformly.

## 7. Requested changes to earlier phases

1. **`packages/http/src/client.ts`:** Add `TimeoutError` / `AbortError` to pre-response failover for idempotent `GET` requests (so comma-separated `baseUrl` failover works without caller-side wrappers when a stopped Docker container stalls DNS/TCP).
2. **`services/booking-service/src/app.ts`:** Add `GET /internal/bookings?status=CONFIRMED&limit=100` so reconciliation Rule 4 can also detect `CONFIRMED` bookings that have zero rows in `payments`.
3. **`apps/web/src/features/checkout/CheckoutPage.tsx` (optional future cleanup):** Once `apps/web/src/lib/payment/usePayment.ts` is granted, `useCheckoutPayment.ts` can merge back into it cleanly.
4. **`apps/web/src/design/tokens.css` (optional):** Consider darkening light-mode `--cb-amber` for small text badges (`#c98a1e` on white is `2.94:1`; `CheckoutPage` currently scopes `#7d5200` locally in light mode).

## 8. Open questions / risks

- **`HOLD_TTL_SEC=20` verification:** Live Acceptance 6 ran with `HOLD_TTL_SEC=20` via shell env; running `dev.sh up` normally restores the default `300 s`.
- **Single-node Socket.IO adapter:** Works cleanly across `realtime-1` and `realtime-2` on one Redis instance; for production multi-AZ deployments, monitor Redis pub/sub latency and `maxConnections`.
- **QEMU `linux/arm64` build duration:** Succeeds reliably with `--concurrency=1`, taking ~15 min total for `booking-service` + `web` under emulation (native ARM Oracle CI builds will be much faster).

## 9. How to run what this phase built

```bash
# 1. Run full checks & integration tests
pnpm format:check
pnpm check
npx turbo run test:integration --concurrency=2

# 2. Start all 18 containers (realtime x2, booking-worker x2, payment-worker, etc.)
COMPOSE_PROFILES=app ./scripts/dev.sh up
./scripts/wait-for-healthy.sh

# 3. Open two browser windows on the same show at http://localhost:3000/shows/<showId>/seats
#    Hold seats in Window A -> see them amber in Window B in < 1 s with "Live · 2 people on this show".

# 4. Inspect realtime & worker logs
docker logs --tail 20 cinebook-realtime-1-1
docker logs --tail 20 cinebook-realtime-2-1
docker logs --tail 20 cinebook-booking-worker-1-1
docker logs --tail 20 cinebook-booking-worker-2-1
docker logs --tail 20 cinebook-payment-worker-1

# 5. Check stream health
docker exec cinebook-redis-1 redis-cli XINFO GROUPS stream:booking
docker exec cinebook-redis-1 redis-cli XINFO GROUPS stream:payment
docker exec cinebook-redis-1 redis-cli XLEN stream:dlq

# 6. Tear down
COMPOSE_PROFILES=app ./scripts/dev.sh down
```

## 10. Visual differences vs. design

- **Seat selection (`seat-live-dark-1440.png` / `seat-live-light-1440.png`):** Matches `docs/design/Seat selection · dark.png` closely — blinking green dot + `"Live · 2 people on this show"` badge next to the theme toggle, curved cyan dotted screen arc, jelly/amber-dot seats, and dashed monospace `"LIVE FEED"` box below the summary panel (with an added subtle `ws`/`polling` indicator on the right so connection mode is clear).
- **Wide IMAX seat maps:** On `1280 px` viewports, wide IMAX rows scroll horizontally inside the seat card (`min-w-0` + `minmax(0,1fr)`) so the `340 px` summary + live feed column stays completely visible.
- **Checkout (`checkout-lost-recovery-dark-1440.png`):** Matches the design system's dot-matrix card aesthetic; adds the 5th `Lost confirmation` radio option and dynamically inserts the `"Recovering via reconciliation…"` step after 30 s.
- **Mobile (`my-bookings-header-390.png`, `ticket-header-390.png`):** Replaces inline text nav links on `<640 px` with a compact `44 px` menu toggle so logo, menu, theme toggle, and avatar remain on a single crisp row; `"Download PDF"` and `"Add to calendar"` stack full-width on `390 px` so neither wraps.
- **Checkout `TEST MODE` badge in light mode:** Uses `#7d5200` on soft amber tint (`bg-amber/10`) in light mode so contrast exceeds WCAG AA (`>= 4.5:1`), achieving Lighthouse Accessibility **100** while preserving `#f5b940` amber in dark mode.
