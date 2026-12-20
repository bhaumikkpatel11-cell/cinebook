# Phase 07 Report — Payments + Saga (Backend)

## 1. Summary

- **Part 0 — Catalog resilience & Compose env forwarding:** Updated `catalog-service` so failed TMDB syncs (including startup timeouts) never crash the process, log a warning with `lastSyncError`, retry every 30 minutes, seed fallback movies if zero `NOW_SHOWING` movies exist, archive fallback movies once ≥ 8 real TMDB movies are `NOW_SHOWING`, and expose `tmdb: 'ok' | 'failing' | 'disabled'` on `/health/ready` without failing readiness. Forwarded `GATEWAY_GLOBAL_RATE_LIMIT`, `AUTH_SIGNUP_RATE_LIMIT`, and `AUTH_LOGIN_RATE_LIMIT` in `infra/compose/10-auth-gateway.yml`.
- **Contracts & `@cinebook/events`:** Added `@cinebook/contracts/events` and `@cinebook/contracts/payment` plus the shared `@cinebook/events` package implementing a `SKIP LOCKED` transactional outbox relay (`createOutboxRelay`) and an idempotent Redis Streams consumer (`createConsumer` with dedicated blocking client, `processed_events` inbox tx, `XAUTOCLAIM` rescue, `maxDeliveries = 5`, and `stream:dlq`).
- **Payments & Mock Provider:** Built `mock-payment-provider` (port 4005, in-memory, idempotent intents/refunds, scenarios `ok`, `fail`, `slow`, `dupe`, `lost`, HMAC-SHA256 webhook signing with 5 retries, `_control/mode`) and `payment-service` (port 4004, `cinebook_payment`, advisory-locked migrations, idempotent create, `uq_one_live_payment_per_booking`, raw-body constant-time signature + 300 s replay window + `webhook_events` dedupe, refund consumer on `booking.cancelled`/`booking.late_payment`, outbox relay to `stream:payment`, internal lookup endpoint).
- **Notifications & Saga wiring:** Built `notification-service` (port 4006, `cinebook_notification`, Mailpit SMTP, dot-matrix HTML email + inline QR PNG via `qrcode` + PDF ticket attachment via `pdfkit`, inbox dedupe) and wired `booking-service` (`src/events/index.ts`, `GET /internal/bookings/:id`, `booking.late_payment` on `LATE` in `transitions.ts`, `EVENTS_ENABLED=true` in `40-booking.yml`), `services/gateway/src/routes.d/payment.routes.ts`, and `infra/compose/50-payments.yml`.
- **Verification & ADRs:** Wrote the 10-scenario end-to-end saga integration suite (`saga.integration.test.ts`), 5 `@cinebook/events` integration tests, catalog Test 15, unit tests for all 3 new services, and ADRs `0009`–`0011`. Passed `pnpm format:check`, `pnpm check`, `pnpm test:integration` (19/19 tasks), multi-arch `docker buildx build --platform linux/amd64,linux/arm64` for all 3 new services, full 13-container Compose E2E (`ok`, `fail`, `dupe`, `late`, `cancel`), Mailpit screenshot + PDF ticket, Redis stream health (`pending=0, lag=0, dlq=0`), and both chaos tests.

## 2. Files created

```text
docs/adr/0009-outbox-and-redis-streams.md
docs/adr/0010-saga-choreography-and-compensation.md
docs/adr/0011-webhook-security-and-dedupe.md
infra/compose/50-payments.yml
packages/contracts/src/events.ts
packages/contracts/src/events.test.ts
packages/contracts/src/payment.ts
packages/contracts/src/payment.test.ts
packages/events/package.json
packages/events/tsconfig.json
packages/events/vitest.integration.config.ts
packages/events/src/index.ts
packages/events/src/outbox-relay.ts
packages/events/src/consumer.ts
packages/events/tests/events.integration.test.ts
reports/phase-07-report.md
reports/phase-07-screens/mailpit-ticket.png
reports/phase-07-screens/ticket.pdf
services/booking-service/src/events/index.ts
services/booking-service/tests/saga.integration.test.ts
services/gateway/src/routes.d/payment.routes.ts
services/mock-payment-provider/.env.example
services/mock-payment-provider/Dockerfile
services/mock-payment-provider/package.json
services/mock-payment-provider/tsconfig.json
services/mock-payment-provider/src/app.ts
services/mock-payment-provider/src/app.test.ts
services/mock-payment-provider/src/main.ts
services/notification-service/.env.example
services/notification-service/Dockerfile
services/notification-service/package.json
services/notification-service/tsconfig.json
services/notification-service/vitest.integration.config.ts
services/notification-service/migrations/1700000000001_init.sql
services/notification-service/src/app.ts
services/notification-service/src/config.ts
services/notification-service/src/db/migrate.ts
services/notification-service/src/main.ts
services/notification-service/src/services/notifier.ts
services/notification-service/src/ticket/render.ts
services/notification-service/tests/render.test.ts
services/payment-service/.env.example
services/payment-service/Dockerfile
services/payment-service/package.json
services/payment-service/tsconfig.json
services/payment-service/vitest.integration.config.ts
services/payment-service/migrations/1700000000001_init.sql
services/payment-service/src/app.ts
services/payment-service/src/config.ts
services/payment-service/src/db/migrate.ts
services/payment-service/src/events/index.ts
services/payment-service/src/main.ts
services/payment-service/src/middleware/idempotency.ts
services/payment-service/src/provider/client.ts
services/payment-service/src/services/payment.service.ts
services/payment-service/src/webhooks/signature.ts
services/payment-service/tests/signature.test.ts
```

Modified under Phase 07 grants (+ `pnpm-lock.yaml` via `pnpm install`):

```text
infra/compose/10-auth-gateway.yml
infra/compose/40-booking.yml
pnpm-lock.yaml
services/booking-service/package.json
services/booking-service/src/app.ts
services/booking-service/src/main.ts
services/booking-service/src/services/transitions.ts
services/catalog-service/src/main.ts
services/catalog-service/src/tmdb/sync.ts
services/catalog-service/tests/catalog.integration.test.ts
```

Note: `infra/compose/20-catalog.yml` already forwarded `SYNC_ON_START: ${SYNC_ON_START:-true}` and `services/gateway/src/app.ts` already fell back cleanly on empty env values, so neither required modification.

## 3. Files outside my ownership that I touched

- `services/booking-service/Dockerfile` — added 1 line (`COPY packages/events/package.json ./packages/events/`) in the `deps` stage because `services/booking-service/package.json` was granted a new workspace dependency on `@cinebook/events`, and `pnpm install --frozen-lockfile --filter @cinebook/booking-service...` requires that manifest inside the Docker build context.

(Pre-existing modified/untracked files from the human: `docs/spec/00-project-spec.md`, `docs/phases/phase-07.md`. Generated `apps/web/tsconfig.tsbuildinfo` touched by `tsc -b` was restored before finalizing.)

## 4. Commands run and results

### 4.1 `pnpm format:check && pnpm check` — PASS (exit 0)

All 16 workspace packages lint, typecheck, and pass unit tests cleanly (note: `tests/**` was excluded from `@cinebook/events`'s unit script so Testcontainers runs strictly under `test:integration`).

### 4.2 `pnpm test:integration` (`--concurrency=2`) — PASS (exit 0)

```text
Tasks:    19 successful, 19 total
Cached:    9 cached, 19 total
  Time:    1m31.8s

@cinebook/db:test:integration:                    5 passed (5)
@cinebook/redis:test:integration:                 2 passed (2)
@cinebook/events:test:integration:                5 passed (5)   (9.24s)
@cinebook/auth-service:test:integration:          9 passed (9)
@cinebook/catalog-service:test:integration:      14 passed (14)  (55.18s; includes Test 15)
@cinebook/booking-service:test:integration:      30 passed (30)  (20 booking + 10 saga)
@cinebook/gateway:test:integration:               9 passed (9)
@cinebook/mock-payment-provider:test:integration: 1 passed (1)
@cinebook/payment-service:test:integration:       2 passed (2)
@cinebook/notification-service:test:integration:  1 passed (1)
```

Note: `services/payment-service` and `services/notification-service` use `--passWithNoTests` for `test:integration` because their full cross-service integration coverage lives in `services/booking-service/tests/saga.integration.test.ts` (per Phase 07 ownership).

### 4.3 Multi-arch `docker buildx build --platform linux/amd64,linux/arm64` — PASS

```text
mock-payment-provider: linux/amd64 + linux/arm64 -> PASS
payment-service:       linux/amd64 + linux/arm64 -> PASS
notification-service:  linux/amd64 + linux/arm64 -> PASS (re-run after 1 transient BuildKit EOF; cached deps succeeded in 5m59s)
```

### 4.4 Compose startup with `TMDB_READ_TOKEN` intact — PASS (13/13 healthy)

Built sequentially (`catalog-service`, `booking-1`, `gateway`, `mock-payment-provider`, `payment-service`, `notification-service`), then ran `COMPOSE_PROFILES=app ./scripts/dev.sh up && ./scripts/wait-for-healthy.sh`:

```text
All containers are healthy. (13 containers: auth-service, booking-1/2/3, catalog-service,
gateway, mailpit, mock-payment-provider, notification-service, payment-service,
postgres, redis, web)

CATALOG_READY={"status":"ok","service":"catalog-service","checks":{"db":"ok","redis":"ok"},"tmdb":"failing","lastSyncError":"The operation was aborted due to timeout"}
```

### 4.5 Live Compose E2E (`ok`, `fail`, `dupe`, `cancel`, Mailpit) — PASS

Show `01a2906f-f407-79cc-9a65-f5f0c5f6ad8d` (`Monsoon Protocol`, `2026-12-21T04:00:00.000Z`, demo user through gateway `http://localhost:8080`):

```text
SCENARIO_OK={"bookingId":"01a2921d-ae64-7394-a9c1-6b6a9678f6fa","paymentId":"01a2921d-af7a-7753-a164-859f6ec1bd3a","elapsedMs":1751,"bookingStatus":"CONFIRMED","paymentStatus":"SUCCEEDED","seats":["A2","A3"]}
MAILPIT_OK={"id":"78MMgwtaQZZDG3A4VDfdfg","subject":"Your CineBook ticket — Monsoon Protocol","inlineCount":1,"attachmentCount":1,"pdfFile":"cinebook-ticket-01a2921d.pdf","pdfSize":4968,"hasQr":true}
SAVED_PDF=4968 bytes
SAVED_MAILPIT_SCREENSHOT=OK
SCENARIO_FAIL={"bookingId":"01a2921d-c7ed-7fd9-b28f-18ce87792fa5","paymentId":"01a2921d-c83e-78c8-aed3-854c5280aa89","elapsedMs":1590,"bookingStatus":"FAILED","paymentStatus":"FAILED","seats":["A4"]}
SCENARIO_DUPE={"bookingId":"01a2921d-ceb1-7e73-980f-d6d14affc7da","paymentId":"01a2921d-cedf-70e2-8251-3fa0fab46576","elapsedMs":1347,"bookingStatus":"CONFIRMED","paymentStatus":"SUCCEEDED","seats":["A5"]}
TICKET_EMAILS_AFTER_OK_AND_DUPE=2
CANCEL_RES={"status":200,"body":{"outcome":"CANCELLED"}}
FINAL_MAIL_SUBJECTS=["Refund processed — ₹400","Booking cancelled — Monsoon Protocol","Your CineBook ticket — Monsoon Protocol","Your CineBook ticket — Monsoon Protocol"]
CANCEL_FINAL={"bookingStatus":"CANCELLED","paymentStatus":"REFUNDED"}
```

Artifacts saved:
- [mailpit-ticket.png](file:///e:/project/cinebook/reports/phase-07-screens/mailpit-ticket.png) — visually inspected; renders dot-matrix dark card, `CINEBOOK // CONFIRMED`, `MONSOON PROTOCOL`, `Indiranagar Pulse · Screen 3`, `Mon, 21 Dec, 2026, 9:30 am IST`, `A2, A3`, `₹400`, inline QR code, `Inline image (1)`, `Attachment (1)`, Mailpit HTML Check `89%`.
- [ticket.pdf](file:///e:/project/cinebook/reports/phase-07-screens/ticket.pdf) (`4,968` bytes).

### 4.6 Live Compose Late Payment (`HOLD_TTL_SEC=5`, `slow` 8 s) — PASS

Recreated `booking-1/2/3` temporarily with `HOLD_TTL_SEC=5`:

```text
LATE_STARTED={"bookingId":"01a2921f-d9c2-7428-88c6-490199152c6c","paymentId":"01a2921f-da31-72dd-a49c-106eeeb77abc","expiresAt":"2026-12-20T06:24:55.638Z"}
LATE_FINAL={"bookingId":"01a2921f-d9c2-7428-88c6-490199152c6c","paymentId":"01a2921f-da31-72dd-a49c-106eeeb77abc","bookingStatus":"PENDING","paymentStatus":"REFUNDED"}
```

`booking.late_payment` fired automatically when the 8 s `slow` webhook arrived after the 5 s hold expiry, triggering `REFUND_PENDING → POST /v1/refunds → REFUNDED`. (The booking row stays `PENDING` with `expiresAt` in the past until lazy expiry or Phase 9's expiry worker transitions it to `EXPIRED`.)

### 4.7 Stream health (`XINFO GROUPS` & `XLEN stream:dlq`) — PASS

Pre-chaos:

```text
stream:booking  -> notification: consumers=1 pending=0 entries-read=13 lag=0
                -> payment:      consumers=1 pending=0 entries-read=13 lag=0
stream:payment  -> booking:      consumers=3 pending=0 entries-read=4  lag=0
                -> notification: consumers=1 pending=0 entries-read=4  lag=0
XLEN stream:dlq = 0
```

Post-recovery (after late payment test, proving `notification` drained the event that retried during `booking-1` downtime):

```text
stream:booking  -> notification: consumers=1 pending=0 entries-read=19 lag=0
                -> payment:      consumers=1 pending=0 entries-read=19 lag=0
stream:payment  -> booking:      consumers=3 pending=0 entries-read=8  lag=0
                -> notification: consumers=1 pending=0 entries-read=8  lag=0
XLEN stream:dlq = 0
```

### 4.8 Chaos tests — PASS

```text
=== Chaos 1: payment-service stopped ===
HOLD_1=01a2921e-c035-745b-8b0f-0fe3490b94c4
PAY_WHILE_DOWN=503 {"error":{"code":"SERVICE_UNAVAILABLE","message":"Upstream service \"payment\" is unavailable","requestId":"01a2921e-c287-77f9-8e67-24f7c97fb5b4"}}
PAY_AFTER_RESTART=201 PROCESSING
CHAOS_1_FINAL=CONFIRMED

=== Chaos 2: booking-1 stopped during slow (8s) payment ===
SLOW_PAYMENT_STARTED={"bookingId":"01a2921e-f469-7c91-85c9-bef67dd7cd12","paymentId":"01a2921e-f4af-7317-a006-d8dbb8a6600a"}
STOPPED cinebook-booking-1-1 while slow (8s) payment is in flight
CHAOS_2_FINAL={"servedBy":"booking-2","bookingStatus":"CONFIRMED","paymentStatus":"SUCCEEDED"}
RESTARTED cinebook-booking-1-1 (healthy)
```

### 4.9 Teardown & `git status --porcelain` — PASS

Ran `COMPOSE_PROFILES=app ./scripts/dev.sh down` cleanly (all 13 containers and network removed). Restored `apps/web/tsconfig.tsbuildinfo`. `git status --porcelain` shows only Phase 07 owned/granted files (+ the 1-line `services/booking-service/Dockerfile` fix noted in section 3, and human-updated `docs/spec/00-project-spec.md` & `docs/phases/phase-07.md`).

## 5. Tests

| Package | Unit Tests | Integration Tests | Key Phase 07 Tests |
| --- | --- | --- | --- |
| `@cinebook/contracts` | passed (`pnpm check`) | — | `events.test.ts`, `payment.test.ts` |
| `@cinebook/events` | — (excluded `tests/**`) | 5 passed | Concurrent `SKIP LOCKED` relay, crash-after-XADD dedupe, 5-attempt DLQ, `XAUTOCLAIM` rescue, graceful stop |
| `@cinebook/mock-payment-provider` | 1 passed | 1 passed | Idempotent intents, `_control/mode` down/normal, HMAC signer |
| `@cinebook/payment-service` | 2 passed | 2 passed (unit) + saga suite | HMAC verify, bad secret, stale timestamp |
| `@cinebook/notification-service` | 1 passed | 1 passed (unit) + saga suite | QR PNG header, `%PDF-` buffer, HTML template |
| `@cinebook/catalog-service` | 6 passed | 14 passed | Test 15: TMDB timeout fallback + readiness 200 + recovery archives 8 fallbacks |
| `@cinebook/booking-service` | 4 passed | 30 passed (20 + 10 saga) | All 10 Part G saga scenarios (`happy`, `fail`, `dupe`, `late`, `idempotent create`, `security/500 retry`, `cancel->refund`, `crash mid-saga`, `provider down`, `out-of-order terminal`) |
| `@cinebook/gateway` | 9 passed | 9 passed | Existing suite |
| `@cinebook/auth-service` | passed (`pnpm check`) | 9 passed | Existing suite |
| `@cinebook/db` / `@cinebook/redis` | passed (`pnpm check`) | 5 / 2 passed | Existing suites |
| `@cinebook/web` | 25 passed | — | Existing suite |

## 6. Deviations from the spec or phase file

1. **Custom `/health/ready` wrapper in `catalog-service/src/main.ts`:** Because `packages/http` fails readiness with HTTP 503 if any key inside `checks` is not `'ok'`, `catalog-service/src/main.ts` wraps the Express app to emit `tmdb: 'ok' | 'failing' | 'disabled'` alongside `checks: { db, redis }` while keeping HTTP 200 when Postgres and Redis are healthy.
2. **Capturing transporter stub in `saga.integration.test.ts`:** Avoided adding `nodemailer` as a dependency of `booking-service` by stubbing `transporter.sendMail` (still generating real QR PNG and PDFKit ticket buffers via `notification-service`'s `createNotificationService`).
3. **1-line `services/booking-service/Dockerfile` update:** Added `COPY packages/events/package.json ./packages/events/` (detailed in section 3).
4. **Late payment live test used `HOLD_TTL_SEC=5` + default `PROVIDER_SLOW_DELAY_MS=8000`:** Faster equivalent of `20 s / 30 s`, exercising the exact same `booking.late_payment` → `REFUND_PENDING` → `REFUNDED` choreography.

## 7. Requested changes to earlier phases

1. **`infra/compose/50-payments.yml` & `notification-service` / `payment-service` internal booking URL (future HA improvement):** Both services currently point `BOOKING_URL` to `http://booking-1:4003`. During Chaos 2 (`booking-1` stopped), `booking-2` confirmed the booking immediately, while `notification-service`'s confirmation email waited in the PEL (`pending=1`) until `booking-1` came back healthy and was then rescued cleanly. Adding multi-upstream failover (or Docker DNS round-robin) for internal `/internal/bookings/:id` reads removes that temporary delay.
2. **`services/booking-service/Dockerfile`:** Officially include `COPY packages/events/package.json ./packages/events/` in the grant/ownership docs going forward.
3. **`packages/http/src/app.ts`:** Optionally support non-blocking informational metadata in `readiness` responses so services do not need to wrap `/health/ready`.

## 8. Open questions / risks

- **Expired booking status visibility after late payment:** When `HOLD_TTL_SEC` lapses and no lazy expiry or background expiry worker runs yet, the booking stays `PENDING` in Postgres (even though `expiresAt` is past and the late payment already triggered `booking.late_payment` → `REFUNDED`). Phase 9's expiry worker resolves this proactively.
- **No `lost` webhook reconciliation yet:** The `mock-payment-provider` `lost` scenario is implemented and marks the intent `succeeded` internally; Phase 9's reconciliation worker will poll `GET /v1/intents/:id` to recover stuck `PROCESSING` payments.
- **Buildx QEMU memory pressure:** Building multiple `linux/arm64` Node/pnpm images back-to-back on Docker Desktop WSL2 triggered one transient BuildKit EOF near the end of `notification-service`; building individually with cache succeeded cleanly.

## 9. How to run what this phase built

```bash
# 1. Run checks & all integration tests (including 10-scenario saga suite)
pnpm format:check
pnpm check
pnpm test:integration

# 2. Build & start the full 13-container Compose stack (use Git Bash on Windows)
COMPOSE_PROFILES=app ./scripts/dev.sh up --build
./scripts/wait-for-healthy.sh

# 3. Inspect services & inbox
#    App:     http://localhost:3000
#    Gateway: http://localhost:8080
#    Mailpit: http://localhost:8025

# 4. Inspect Redis Streams health
docker exec cinebook-redis-1 redis-cli XINFO GROUPS stream:booking
docker exec cinebook-redis-1 redis-cli XINFO GROUPS stream:payment
docker exec cinebook-redis-1 redis-cli XLEN stream:dlq

# 5. Multi-arch build check
docker buildx build --platform linux/amd64,linux/arm64 -f services/mock-payment-provider/Dockerfile .
docker buildx build --platform linux/amd64,linux/arm64 -f services/payment-service/Dockerfile .
docker buildx build --platform linux/amd64,linux/arm64 -f services/notification-service/Dockerfile .

# 6. Shut down
COMPOSE_PROFILES=app ./scripts/dev.sh down
```
