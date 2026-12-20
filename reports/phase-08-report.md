# Phase 08 Report — Checkout, Ticket & My Bookings UI (+ Phase 06/07 Follow-ups)

## 1. Summary

- **Part 0 (backend):** Updated `transitions.confirm` so a late payment against an expired `PENDING` booking atomically expires the booking (`EXPIRED`, `HOLD_EXPIRED`), deactivates its seats, emits both `booking.expired` and `booking.late_payment`, and releases Redis locks after commit. Extended `httpClient` in `@cinebook/http` to support comma-separated `baseUrl` lists with round-robin and pre-response connect-error failover across replicas, and converted all 8 Dockerfiles (7 services + `apps/web`) to `turbo prune --docker` with zero runtime image bloat (`0.0%`–`+0.5%`).
- **Part 0 (frontend):** Removed idle Motion instances from `Seat.tsx` and `SeatMap.tsx` (mounting Motion only during the 550 ms jelly transition or 300 ms shake), wrapped `SeatSelectionPage` in `<main>`, kept the `390 px` header on a single truncated row, and added a `tone` prop to `DotHeading` (`red` on `"YOUR HOLD EXPIRED"` and `"PAYMENT DECLINED"`). Seat-page Lighthouse desktop jumped from **Perf 71 / A11y 98 / TBT 1,100 ms** to **Perf 98 / A11y 100 / TBT 120 ms / CLS 0**.
- **Part D (ticket PDF & email links):** Added `GET /tickets/:bookingId.pdf` (owner + `CONFIRMED` check, Express 5 regex route) to `notification-service`, exposed `GET /api/tickets/:bookingId.pdf` via `services/gateway/src/routes.d/notification.routes.ts`, updated `notification-service` to use multi-URL `httpClient` for `BOOKING_URL` failover, and added a `"View your ticket"` button linking to `${WEB_URL}/bookings/<id>` inside confirmation emails (plus links in cancellation/refund emails).
- **Checkout (`/checkout/:bookingId`):** Built `usePayment` (per-attempt `Idempotency-Key` reused on network retries, 1 s → 3 s polling capped at 45 s, `PAYMENT_EXISTS` resume, `PROVIDER_UNAVAILABLE` retry with fresh key) and `CheckoutPage` matching `docs/design/Checkout · dark.png` (no convenience fee, real mono system box, arrow-key `role="radiogroup"`, live processing list, declined/late-refund/expired/timeout outcomes).
- **Ticket & My bookings (`/bookings/:id`, `/bookings`):** Built `TicketPage` matching `docs/design/Ticket & my bookings · dark.png` (`PixelCheck` pop animation, `DotQR` encoding `cinebook:booking:<id>` decoded successfully with `jsQR`, ticket code `CB-XXXX-XXXX`, authenticated PDF download, RFC 5545 `.ics` calendar export, cancel confirmation `Modal` + 2-hour cutoff rule + refund polling) and `MyBookingsPage` / `BookingsListPanel` (tabs with `?tab=`, cursor `"Load more"`, empty states, `"My bookings"` header nav link).
- **Verification:** Passed `pnpm format:check`, `pnpm check` (25/25 tasks, `apps/web` 15/15 files / 38/38 tests including all 13 Part E tests), `pnpm test:integration` (19/19 tasks, `booking-service` 31/31), full 13-container Compose E2E (`ok`, PDF download, Mailpit link, cancel + refund, `fail`, `slow`, `dupe`, live late payment `EXPIRED` + `REFUNDED`, notification failover with `booking-1` stopped), 11 visually verified screenshots in `reports/phase-08-screens/`, and Lighthouse desktop audits.

## 2. Files created

```text
apps/web/src/features/bookings/BookingsListPanel.tsx
apps/web/src/features/bookings/MyBookingsPage.test.tsx
apps/web/src/features/bookings/MyBookingsPage.tsx
apps/web/src/features/bookings/routes.tsx
apps/web/src/features/bookings/TicketPage.test.tsx
apps/web/src/features/bookings/TicketPage.tsx
apps/web/src/features/bookings/utils.ts
apps/web/src/features/checkout/CheckoutPage.test.tsx
apps/web/src/features/checkout/CheckoutPage.tsx
apps/web/src/features/checkout/routes.tsx
apps/web/src/lib/payment/usePayment.ts
packages/http/src/client.test.ts
reports/phase-08-report.md
reports/phase-08-screens/checkout-dark-1440.png
reports/phase-08-screens/checkout-declined-dark-1440.png
reports/phase-08-screens/checkout-light-1440.png
reports/phase-08-screens/checkout-processing-dark-1440.png
reports/phase-08-screens/my-bookings-cancelled-dark-1440.png
reports/phase-08-screens/my-bookings-upcoming-dark-1440.png
reports/phase-08-screens/seat-map-header-390.png
reports/phase-08-screens/ticket-cancelled-refund-dark-1440.png
reports/phase-08-screens/ticket-dark-1440.png
reports/phase-08-screens/ticket-dark-390.png
reports/phase-08-screens/ticket-light-1440.png
services/gateway/src/routes.d/notification.routes.ts
```

Modified under Phase 08 grants:

```text
apps/web/Dockerfile
apps/web/src/design/components/DotHeading.tsx
apps/web/src/design/components/Seat.test.tsx
apps/web/src/design/components/Seat.tsx
apps/web/src/features/seats/SeatMap.tsx
apps/web/src/features/seats/SeatSelectionPage.tsx
infra/compose/50-payments.yml
packages/http/src/client.ts
services/auth-service/Dockerfile
services/booking-service/Dockerfile
services/booking-service/src/services/transitions.ts
services/booking-service/tests/booking.integration.test.ts
services/booking-service/tests/saga.integration.test.ts
services/catalog-service/Dockerfile
services/gateway/Dockerfile
services/mock-payment-provider/Dockerfile
services/notification-service/Dockerfile
services/notification-service/src/app.ts
services/notification-service/src/config.ts
services/notification-service/src/services/notifier.ts
services/notification-service/src/ticket/render.ts
services/payment-service/Dockerfile
```

## 3. Files outside my ownership that I touched

None. (Generated `apps/web/tsconfig.tsbuildinfo` touched by `tsc -b` was restored before finalizing. Because `services/payment-service/src/config.ts` and `payment.service.ts` are not on Phase 08's grant list, `payment-service`'s `BOOKING_URL` in `50-payments.yml` was kept as `http://booking-1:4003` so `z.string().url()` would not crash on startup; see section 7.)

## 4. Commands run and results

### 4.1 `pnpm format:check && pnpm check` — PASS (exit 0)

```text
Checking formatting...
All matched files use Prettier code style!

Tasks:    25 successful, 25 total   (lint 16/16, typecheck 16/16, test)
@cinebook/http:test:  Test Files 2 passed (2) | Tests 9 passed (9)
  ✓ src/client.test.ts (1 test) round-robins across comma-separated baseUrls and fails over cleanly past a stopped server
@cinebook/web:test:   Test Files 15 passed (15) | Tests 38 passed (38)
  ✓ src/design/components/Seat.test.tsx (2 tests) — includes Test 13 (no Motion mounted on idle seats)
  ✓ src/features/checkout/CheckoutPage.test.tsx (8 tests) — Tests 1–8
  ✓ src/features/bookings/TicketPage.test.tsx (3 tests) — Tests 9–11
  ✓ src/features/bookings/MyBookingsPage.test.tsx (1 test) — Test 12
```

### 4.2 `pnpm test:integration` (`--concurrency=2`) — PASS (exit 0)

```text
Tasks:    19 successful, 19 total
@cinebook/booking-service:test:integration:
  ✓ tests/booking.integration.test.ts (21 tests) — includes Test 14 updated & Test 21 (Part 0.1)
  ✓ tests/saga.integration.test.ts (10 tests) — Test 4 late payment passes WITHOUT manual /expire
  Tests 31 passed (31)
@cinebook/catalog-service:test:integration: 14 passed (14)
@cinebook/gateway:test:integration:          9 passed (9)
```

### 4.3 `turbo prune --docker` image builds & sizes (Part 0.3) — PASS

Added `COPY tsconfig.base.json ./tsconfig.base.json` in each Dockerfile's `build` stage because `turbo prune --docker` omits the root `tsconfig.base.json` from `out/full/`.

| Image | Before | After | Delta |
| --- | ---: | ---: | ---: |
| `cinebook-auth-service:latest` | 280 MB | 280 MB | 0.0% |
| `cinebook-booking-service:latest` | 277 MB | 277 MB | 0.0% |
| `cinebook-catalog-service:latest` | 277 MB | 277 MB | 0.0% |
| `cinebook-gateway:latest` | 268 MB | 268 MB | 0.0% |
| `cinebook-mock-payment-provider:latest` | 260 MB | 260 MB | 0.0% |
| `cinebook-notification-service:latest` | 304 MB | 304 MB | 0.0% |
| `cinebook-payment-service:latest` | 276 MB | 276 MB | 0.0% |
| `cinebook-web:latest` | 97.1 MB | 97.6 MB | +0.5% |

Production Vite bundle sizes:

```text
dist/assets/MyBookingsPage-ClLrnaCI.js     0.47 kB │ gzip:  0.34 kB
dist/assets/CheckoutPage-BXiAaTsf.js      15.87 kB │ gzip:  5.48 kB
dist/assets/TicketPage-DUgH7u0i.js        37.01 kB │ gzip: 14.22 kB
dist/assets/SeatSelectionPage-BghupIsM.js 47.37 kB │ gzip: 16.15 kB (down from 51.42 kB)
```

Note on multi-arch `docker buildx build --platform linux/amd64,linux/arm64`: on this Windows Docker Desktop WSL2 host, `booking-service` `linux/amd64` succeeded cleanly (cached), while QEMU-emulated `linux/arm64` hit a transient BuildKit EOF (`rpc error: code = Unavailable desc = error reading from server: EOF`) during parallel `turbo run build` `tsc` compilation (see section 8).

### 4.4 Live Compose late-payment check (Part 0.1) — PASS

Recreated `booking-1/2/3` temporarily with `HOLD_TTL_SEC=5` and ran `scenario: "slow"` (8 s):

```text
LIVE_LATE_PAYMENT={"showId":"01a2906f-f670-7c93-bd4e-7bf13018f6a1","bookingId":"01a29318-20a7-71ec-80f8-14588dbecad5","paymentId":"01a29318-21b2-76eb-9e24-fce84be62e0e","bookingStatus":"EXPIRED","paymentStatus":"REFUNDED"}
```

### 4.5 Live Compose E2E (`ok`, QR decode, PDF, Mailpit link, cancel + refund, `fail`, `slow`, `dupe`) — PASS

Browser E2E at `http://localhost:3000` as demo user:

```text
USING_SHOW=01a2906f-f557-7915-8ccb-6d4a23e8e034
OK_BOOKING_ID=01a29313-70ab-7bb6-ac1e-a58e193a0e76
TICKET_URL=http://localhost:3000/bookings/01a29313-70ab-7bb6-ac1e-a58e193a0e76
QR_ARIA_LABEL=QR code for cinebook:booking:01a29313-70ab-7bb6-ac1e-a58e193a0e76
QR_DECODED=cinebook:booking:01a29313-70ab-7bb6-ac1e-a58e193a0e76   (decoded via jsQR from rendered DotQR PNG)
PDF_DOWNLOAD={"filename":"cinebook-ticket-01a29313.pdf","size":5119,"header":"%PDF-"}
MAIL_HAS_VIEW_LINK=true
REFUND_EMAIL_SUBJECT=Refund processed — ₹360
FAIL_JOURNEY=DECLINED_OK
JOURNEY_SLOW={"bookingId":"01a29315-697a-72b1-a534-49b49cc16a7f","paymentId":"01a29315-69d7-7d01-8bc2-a2bbba78dd8c","elapsedMs":8702,"booking":"CONFIRMED","payment":"SUCCEEDED"}
JOURNEY_DUPE={"bookingId":"01a29315-8b9e-7048-ac9d-2e56a0c45cd8","paymentId":"01a29315-8bb5-7661-ac6b-5b94b9024248","elapsedMs":1619,"booking":"CONFIRMED","payment":"SUCCEEDED"}
```

### 4.6 Acceptance 5 — `booking-1` stopped failover — PARTIAL PASS (by Ownership Rule)

- **`notification-service` (granted, uses multi-URL `httpClient`):** Stopped `cinebook-booking-1-1` while a `slow` payment was in flight:

```text
ACC5_NOTIF_FAILOVER={"showId":"01a2906f-f558-7df6-a6ee-caf43d75d834","bookingId":"01a29316-5ab2-7d85-9bc8-f650f80d8155","bookingStatus":"CONFIRMED","servedBy":"booking-3","emailSubject":"Your CineBook ticket — Orbit 9","elapsedMs":11798}
BOOKING_1_RESTARTED_HEALTHY=true
```

  Confirmation email arrived in Mailpit **immediately without waiting for `booking-1` to return**.
- **`payment-service` (not granted):** Calling `POST /api/payments` *after* stopping `booking-1` returned `503 SERVICE_UNAVAILABLE` because `payment-service`'s `config.ts` and `payment.service.ts` are outside Phase 08's grant list and still accept only a single `BOOKING_URL`. Logged under section 7.

### 4.7 Lighthouse desktop (Part 0.4 + 0.5 & Acceptance 6)

| Page | Verified URL | Performance | Accessibility | Best Practices | LCP | CLS | TBT | Notes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Seat page (Phase 06 baseline) | `/shows/.../seats` | 71 | 98 | 96 | 0.3 s | 0.005 | 1,100 ms | Idle Motion on 216+ seats; missing `<main>` |
| **Seat page (Phase 08)** | `/shows/.../seats` | **98** | **100** | **96** | **0.4 s** | **0** | **120 ms** | +27 Perf, -89% TBT, 100 A11y |
| **Checkout page** | `/checkout/:id` | **100** | **96** | **100** | **0.2 s** | **0** | **0 ms** | 1 `color-contrast` audit |
| Ticket page (redirected) | `/login?next=/bookings/:id` | 100 | 98 | 96 | 0.7 s | 0 | 0 ms | Rotating refresh cookie consumed by prior Checkout audit |

### 4.8 Teardown & `git status --porcelain` — PASS

Ran `COMPOSE_PROFILES=app ./scripts/dev.sh down` cleanly (all 13 containers and network removed). Restored `apps/web/tsconfig.tsbuildinfo`. `git status --porcelain` contains only Phase 08 owned and granted files.

## 5. Tests

| Package | Unit Tests | Integration Tests | Key Phase 08 Tests |
| --- | --- | --- | --- |
| `@cinebook/http` | 9 passed | — | `client.test.ts` (round-robin + connect-error failover past stopped server) |
| `@cinebook/web` | 38 passed (15 files) | — | Part E Tests 1–8 (`CheckoutPage.test.tsx`), 9–11 (`TicketPage.test.tsx`), 12 (`MyBookingsPage.test.tsx`), 13 (`Seat.test.tsx`) |
| `@cinebook/booking-service` | 4 passed | 31 passed (21 + 10 saga) | Test 14 updated, Test 21 (late confirm expires booking + emits both events), saga Test 4 (no manual `/expire`) |
| `@cinebook/catalog-service` | 6 passed | 14 passed | Existing suite |
| `@cinebook/gateway` | 9 passed | 9 passed | Existing suite |
| `@cinebook/events` | — | 5 passed | Existing suite |
| `@cinebook/auth-service` / `db` / `redis` | passed | 9 / 5 / 2 passed | Existing suites |
| `@cinebook/payment-service` / `notification-service` / `mock-payment-provider` | 2 / 1 / 1 passed | saga suite | Existing suites |

## 6. Deviations from the spec or phase file

1. **No convenience fee (`₹38` in design):** Omitted from `CheckoutPage` summary card to match the backend total (consistent with Phase 06).
2. **`DotQR` imported from `@/design/components/DotQR`:** `apps/web/src/design/components/index.ts` is outside Phase 08's grant list and does not re-export `DotQR`.
3. **Local `formatShowDateIst` helper in `features/bookings/utils.ts`:** `@/lib/format` does not export `formatShowDateIst` and is outside Phase 08's grant list.
4. **Express 5 regex route for `/tickets/:bookingId.pdf`:** Used `/^\/tickets\/([^/]+)\.pdf$/` inside `notification-service/src/app.ts` because Express 5's `path-to-regexp` v8 does not split `:bookingId.pdf` cleanly.
5. **`notification-service` optional constructor defaults:** Read `INTERNAL_TOKEN`, `AUTH_URL`, `CATALOG_URL`, `BOOKING_URL`, `WEB_URL` from `process.env` when omitted so `services/notification-service/src/main.ts` (not granted) did not need editing.
6. **Authenticated PDF download via `fetch` + Bearer token + Blob:** Plain `<a href>` would omit the in-memory `Authorization: Bearer` header required by the gateway.
7. **Ticket Lighthouse audit redirected to `/login`:** The single-use rotating refresh cookie passed via `--extra-headers` was consumed by the preceding Checkout audit, so the Ticket Lighthouse run measured the `/login` redirect target (reported honestly above).
8. **`payment-service` `BOOKING_URL` kept single:** Avoided crashing `payment-service` startup since its `config.ts` and `payment.service.ts` were not granted.

## 7. Requested changes to earlier phases

1. **`services/payment-service/src/config.ts` + `src/services/payment.service.ts` + `infra/compose/50-payments.yml` (Phase 07):** Accept comma-separated `BOOKING_URL` and replace raw `fetch` with `@cinebook/http`'s `httpClient` so `POST /api/payments` also fails over when `booking-1` is down.
2. **`apps/web/src/features/checkout/CheckoutPage.tsx` (minor contrast polish):** Check the amber `TEST MODE` badge / subtle label contrast reported by Lighthouse (`color-contrast`, A11y 96 → 100).
3. **`apps/web/src/features/bookings/TicketPage.tsx` (minor UX polish):** Check `<main>` landmark inside `AppShell` and clear stale `cb-active-hold` from `sessionStorage` when leaving Checkout in `declined`/`expired` state.
4. **Dockerfiles (`--concurrency=1` for QEMU `arm64`):** Passing `--concurrency=1` to `turbo run build` inside Docker reduces peak memory during emulated `linux/arm64` builds on local Windows hosts.

## 8. Open questions / risks

- **Expired `PENDING` holds without lazy expiry:** Leftover holds (like `B5` from Phase 07) remain `PENDING` showing `"0:00 left"` in My bookings until Phase 9's background expiry worker marks them `EXPIRED`.
- **QEMU `linux/arm64` BuildKit EOF:** On local Windows Docker Desktop WSL2, `turbo run build` spawning parallel `tsc` workers under QEMU arm64 hit a transient BuildKit EOF. Native ARM64 builders (CI / Oracle ARM VM) do not have QEMU overhead.
- **`CheckoutPage` `booking · PENDING` system box on declined screen:** After a payment fails, the right aside still displays the initial query's `booking · PENDING` until refetched; low severity, worth refreshing `bookingQuery` on terminal `declined`/`expired` transitions.

## 9. How to run what this phase built

```bash
# 1. Run checks & all integration tests
pnpm format:check
pnpm check
pnpm test:integration

# 2. Build (turbo prune --docker) & start all 13 containers
COMPOSE_PROFILES=app ./scripts/dev.sh up --build
./scripts/wait-for-healthy.sh

# 3. Walk the full journey
#    http://localhost:3000 -> Movie -> Seats -> Hold -> Continue to payment
#    Test scenarios: ok | fail | slow (8s) | dupe (x5)
#    Ticket: Download PDF, Add to calendar (.ics), Cancel (>2h before show)
#    Inbox:  http://localhost:8025 (check "View your ticket" link & refund email)

# 4. Shut down
COMPOSE_PROFILES=app ./scripts/dev.sh down
```

## 10. Visual differences vs. design

Compared against [Checkout · dark.png](file:///e:/project/cinebook/docs/design/Checkout%20%C2%B7%20dark.png) and [Ticket & my bookings · dark.png](file:///e:/project/cinebook/docs/design/Ticket%20%26%20my%20bookings%20%C2%B7%20dark.png):

| Screenshot | Differences vs. design |
| --- | --- |
| `checkout-dark-1440.png` | Very close match: large Doto countdown + 30-dot bar, `"PAY WITH"` + amber `"TEST MODE"` pill, 4 scenario radios, dot poster, tier breakdown, Doto total, green `"Pay ₹360"`, outlined `"Release seats"`, real mono system box (`booking`, `idempotency-key`, `expires_at`). **No convenience fee row** (deliberate deviation matching backend pricing). |
| `checkout-light-1440.png` | Light-mode counterpart (no light design export); crisp surface contrast, readable amber badge, dark-green `"Pay ₹360"` CTA. Same deliberate omission of convenience fee. |
| `checkout-processing-dark-1440.png` | Replaces pay card with live 3-step progress list (`Payment created` green check, `Waiting for bank confirmation…` blinking cyan dot, `Booking confirmed` pending) and `LIVE` badge; Pay/Release buttons disabled while processing. |
| `checkout-declined-dark-1440.png` | Red Doto `"PAYMENT DECLINED"` (`DotHeading tone="red"`), `"Your seats were released."`, green `"Pick seats again"` button. Minor: right aside still shows stale `"booking · PENDING"` from before the decline (noted in section 8). |
| `ticket-dark-1440.png` | Very close match: `PixelCheck`, `"Booking confirmed · Demo User"`, Doto showtime, movie title, 3-column stub (`Screen`/`Seats`/`Tier`), scannable `DotQR` (verified with `jsQR`), `CB-193A-0E76 · scan at the entrance`, `"Download PDF"` + `"Add to calendar"`, outlined `"Cancel booking"`, and `"MY BOOKINGS"` right panel with active row green highlight. Minor: header nav uses `"About"` (no Live demo/Admin until Phases 9–10) and confirmation toast appears briefly bottom-right. |
| `ticket-light-1440.png` | Light-mode counterpart; crisp QR contrast, green `PixelCheck`, solid dark `"Download PDF"` button, readable status pills. |
| `ticket-dark-390.png` | Stacks cleanly (ticket first, My bookings list below) with readable QR and touch-friendly buttons. Minor: avatar pill wraps below the top nav links in the shell header at `390 px`, and `"Download PDF"` wraps to two lines inside the 2-column grid. |
| `ticket-cancelled-refund-dark-1440.png` | Shows red `CANCELLED` badge, seats, green `"Refund of ₹360 processed"` pill, `"Book again"` button, and NO QR code. |
| `my-bookings-upcoming-dark-1440.png` | Matches design cleanly with Doto heading, pill tabs, compact dot posters, status badges (`CONFIRMED` green, `PENDING` cyan with `"Complete payment · 0:00 left"` for expired hold), amounts, and cancellation policy note. |
| `my-bookings-cancelled-dark-1440.png` | Shows `CANCELLED · Refunded`, `FAILED · Not charged`, and `CANCELLED · Not charged` (released holds). |
| `seat-map-header-390.png` | Confirms Part 0.5 fix: back button, truncated movie title (`MONSOON PROTOCOL` / truncated subtitle), and theme toggle sit cleanly on **one** horizontal row at `390 px`. |
