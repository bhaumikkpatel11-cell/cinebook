# Phase 07 — Payments + saga (backend): outbox relay, Redis Streams, payments, mock provider, notifications

> Read `docs/spec/00-project-spec.md` fully first. **The spec changed again:** replace your copy.
> New in section 3 (Mailpit port) and section 8 (`booking.late_payment`, payment statuses,
> mock-provider scenarios). Backend only: the checkout, ticket and bookings pages come in Phase 8.

## Goal
1. **Part 0:** the catalog never crashes or shows an empty site when TMDB is unreachable, and Compose
   forwards the rate-limit and sync settings.
2. **`@cinebook/events`:** a transactional **outbox relay** to Redis Streams and an **idempotent
   consumer** (inbox table, retries, `XAUTOCLAIM`, dead-letter stream).
3. **payment-service:** idempotent payment creation, signed + deduplicated webhooks, refunds.
4. **mock-payment-provider:** realistic fake provider with scenarios `ok`, `fail`, `slow`, `dupe`, `lost`.
5. **The saga (choreography):** payment succeeded → booking CONFIRMED; payment failed → booking FAILED
   and seats freed; money arrives after the hold expired → **automatic refund**; confirmed booking
   cancelled → refund.
6. **notification-service:** emails with a QR code and a PDF ticket, delivered to Mailpit.

## Files this phase OWNS
```
/packages/events/**
/packages/contracts/src/events.ts       (+ events.test.ts)
/packages/contracts/src/payment.ts      (+ payment.test.ts)
/services/payment-service/**
/services/mock-payment-provider/**
/services/notification-service/**
/services/booking-service/src/events/**          (new folder: relay + consumers wiring)
/services/booking-service/tests/saga.integration.test.ts   (new file)
/services/gateway/src/routes.d/payment.routes.ts
/infra/compose/50-payments.yml
/docs/adr/0009-outbox-and-redis-streams.md
/docs/adr/0010-saga-choreography-and-compensation.md
/docs/adr/0011-webhook-security-and-dedupe.md
/reports/phase-07-report.md
/pnpm-lock.yaml                         (through pnpm only)
```
### Grants (only these, only as described)
```
/services/catalog-service/src/main.ts                   Part 0.1
/services/catalog-service/src/tmdb/sync.ts               Part 0.1
/services/catalog-service/tests/catalog.integration.test.ts   Part 0.1 (add tests)
/infra/compose/10-auth-gateway.yml                       Part 0.2
/infra/compose/20-catalog.yml                            Part 0.2
/services/gateway/src/app.ts                             Part 0.2 (treat empty env values as unset, only if needed)
/services/booking-service/src/main.ts                    start the relay and consumers
/services/booking-service/src/app.ts                     add GET /internal/bookings/:id
/services/booking-service/src/services/transitions.ts    emit booking.late_payment on LATE
/services/booking-service/package.json                   add @cinebook/events
/infra/compose/40-booking.yml                            new env for booking replicas only
```

---

## Part 0
### 0.1 Catalog survives TMDB being unreachable
In Phase 06, `catalog-service` crashed at startup because the TMDB sync timed out (TMDB is blocked on
some Indian networks). Fix:
- A failed sync (at startup or scheduled) **never** crashes the process: log a warning, record
  `lastSyncError`, and retry every 30 minutes.
- If the sync fails **and** there are zero `NOW_SHOWING` movies, load the fallback movies and generate
  shows, exactly as when no token is set. The site must never be empty.
- When TMDB later succeeds, real movies are upserted as usual (fallback movies may stay; mark them
  `ARCHIVED` once at least 8 TMDB movies are `NOW_SHOWING`).
- Expose `tmdb: 'ok' | 'failing' | 'disabled'` in `/health/ready` details **without** failing readiness.
- Tests: token set + fake TMDB that times out → service starts, fallback movies present, readiness 200;
  then the fake recovers → the next sync upserts TMDB movies and archives the fallbacks.

### 0.2 Compose forwards settings
- `10-auth-gateway.yml`: forward `GATEWAY_GLOBAL_RATE_LIMIT`, `AUTH_SIGNUP_RATE_LIMIT`,
  `AUTH_LOGIN_RATE_LIMIT` from the developer's root `.env` (unset or empty → gateway defaults).
- `20-catalog.yml`: forward `SYNC_ON_START` (default `true`).

---

## Part A — `@cinebook/events` (new shared package)
- **Envelope** (Zod, in `@cinebook/contracts/events`): `{ eventId: uuidv7, type, occurredAt, aggregateId,
  version: 1, payload }`. Payload schemas per type (reuse the booking event schemas already in
  `@cinebook/contracts/booking`; add payment events and `booking.late_payment` here).
- **Outbox relay** `createOutboxRelay({ pool, redis, stream, logger, batchSize = 100, intervalMs = 200 })`:
  loop → in one transaction: `SELECT … FROM outbox WHERE published_at IS NULL ORDER BY created_at, id
  LIMIT $1 FOR UPDATE SKIP LOCKED` → `XADD stream MAXLEN ~ 100000 * event <json>` (pipelined) → set
  `published_at = now()` → commit. Safe with many replicas (SKIP LOCKED). Delivery is **at least once**
  (crash after XADD, before commit → republished), so consumers must dedupe. Expose `outboxLagMs()`
  (age of the oldest unpublished row). Stops cleanly on shutdown.
- **Consumer** `createConsumer({ redis, pool, stream, group, consumer, handlers, logger, concurrency = 4,
  maxDeliveries = 5, claimIdleMs = 30000 })`:
  - `XGROUP CREATE … MKSTREAM` (ignore BUSYGROUP); `XREADGROUP GROUP g c COUNT 10 BLOCK 5000 STREAMS s >`.
  - For each message: parse + validate the envelope (invalid → DLQ at once). Run the handler **inside a DB
    transaction** that first does `INSERT INTO processed_events(event_id) VALUES ($1) ON CONFLICT DO NOTHING`;
    0 rows → already processed → commit and `XACK`. Otherwise run the handler with the transaction client,
    commit, then `XACK`.
  - Handler error → no ack. Every 15 s, `XAUTOCLAIM` messages idle longer than `claimIdleMs` (this also
    rescues messages from a crashed consumer); when a message's delivery count reaches `maxDeliveries`,
    `XADD stream:dlq` with `{ stream, group, messageId, error, event }` and `XACK` the original.
  - Unknown event types are acked and ignored (log at debug).
  - Graceful stop: stop reading, finish in-flight handlers, then return.
- Integration tests (Testcontainers):
  1. relay publishes every row once in the normal case; 2 relays running concurrently never publish the
     same row twice in one pass;
  2. crash between XADD and commit (inject a throw) → the event is published twice, the consumer's handler
     side effect happens **once**;
  3. a handler that always throws → 5 attempts, then the message is in `stream:dlq` and acked;
  4. a consumer that crashes holding pending messages → another consumer claims and processes them;
  5. graceful stop waits for an in-flight handler.

---

## Part B — booking-service wiring (granted files + new `src/events/`)
- Start the outbox relay (`stream:booking`) in every replica.
- Consumer group `booking` on `stream:payment`:
  - `payment.succeeded { paymentId, bookingId }` → `transitions.confirm`. Outcome `LATE` → write outbox
    `booking.late_payment { bookingId, paymentId }` **in the same transaction** (grant: `transitions.ts`).
  - `payment.failed { paymentId, bookingId, reason }` → `transitions.fail` (only if still PENDING).
- `GET /internal/bookings/:id` (internal token): `{ id, userId, showId, status, totalPaise, expiresAt,
  showStartsAt, seats }` for payment and notification.
- Env added in `40-booking.yml`: `EVENTS_ENABLED=true`.

---

## Part C — payment-service (port 4004, DB `cinebook_payment`)
### Migrations
```sql
payments(id uuid PK, booking_id uuid NOT NULL, user_id uuid NOT NULL,
  amount_paise int NOT NULL CHECK (amount_paise > 0), currency text NOT NULL DEFAULT 'INR',
  status text NOT NULL CHECK (status IN ('CREATED','PROCESSING','SUCCEEDED','FAILED','REFUND_PENDING','REFUNDED')),
  scenario text NOT NULL, provider_ref text UNIQUE, refund_ref text UNIQUE, failure_reason text,
  version int NOT NULL DEFAULT 1, created_at, updated_at)
CREATE UNIQUE INDEX uq_one_live_payment_per_booking ON payments (booking_id)
  WHERE status <> 'FAILED';
idempotency_keys (same shape and behaviour as booking-service; copy the middleware into this service)
webhook_events(provider_event_id text PK, type text, received_at timestamptz DEFAULT now(), payload jsonb)
outbox, processed_events  (same shapes as booking-service)
```
### Create payment — `POST /payments` (user, `Idempotency-Key` required) — body `{ bookingId, scenario }`
1. Fetch the booking from `GET {BOOKING_URL}/internal/bookings/:id` (outside any transaction). Not found
   or not the caller's → 404; status ≠ PENDING or expired → 409 `BOOKING_NOT_PAYABLE`.
2. Transaction: insert payment `CREATED` with the booking's total. Unique violation → 409 `PAYMENT_EXISTS`
   with the existing payment id.
3. Call the provider `POST /v1/intents` (outside the transaction; 3 s timeout; circuit breaker) with
   `Idempotency-Key = payment.id`, `reference = payment.id`, `amountPaise`, `scenario`, `webhookUrl`.
   Success → `PROCESSING` + `provider_ref`. Provider unreachable → mark `FAILED` (`failure_reason =
   'PROVIDER_UNAVAILABLE'`) → 502 `PROVIDER_UNAVAILABLE` (the user can try again with a new key).
4. 201 `{ payment: PaymentDto }`.

`GET /payments/:id` and `GET /payments?bookingId=` (owner) — the frontend polls these in Phase 8.

### Webhook — `POST /webhooks/provider` (called by the provider directly on the internal network; no gateway route)
- Raw body; header `x-cb-signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<rawBody>">` with
  `WEBHOOK_SECRET`. Constant-time compare. Reject when the signature is wrong (401 `BAD_SIGNATURE`) or
  `|now − t| > 300 s` (401 `STALE_WEBHOOK`, replay protection).
- One transaction: `INSERT INTO webhook_events … ON CONFLICT DO NOTHING` → duplicate → 200
  `{ duplicate: true }`. Else `SELECT payment … FOR UPDATE` by `provider_ref` and apply:
  - `payment.succeeded`: PROCESSING → SUCCEEDED + outbox `payment.succeeded`
  - `payment.failed`: PROCESSING → FAILED + outbox `payment.failed`
  - `refund.succeeded`: REFUND_PENDING → REFUNDED + outbox `payment.refunded`
  Any other combination (out of order, already final) → record and ignore. 200 fast.

### Refunds (consumer group `payment` on `stream:booking`)
- `booking.cancelled` (from CONFIRMED) and `booking.late_payment` → if the payment is SUCCEEDED: in a
  transaction set `REFUND_PENDING`; after commit call `POST /v1/refunds` with
  `Idempotency-Key = refund:<paymentId>`. The refund webhook completes it. If the provider call fails,
  the event stays unacked and is retried (the provider's idempotency makes retries safe).
- Relay: `stream:payment`.

### Internal
`GET /internal/payments/by-booking/:bookingId` (for notification and Phase 9 reconciliation).

---

## Part D — mock-payment-provider (port 4005, in-memory, single instance)
- `POST /v1/intents` (requires `Idempotency-Key`; same key → same intent, no second webhook schedule):
  returns `{ id: 'pi_…', status: 'processing' }`, then by scenario:
  `ok` → `payment.succeeded` after 1 s; `fail` → `payment.failed` after 1 s; `slow` → succeeded after 8 s;
  `dupe` → the **same** succeeded event (same event id) delivered 5 times, about 300 ms apart;
  `lost` → no webhook ever (the intent still shows `succeeded` on `GET /v1/intents/:id`).
- `GET /v1/intents/:id` → status (for reconciliation later).
- `POST /v1/refunds { intentId }` (idempotent) → `refund.succeeded` webhook after 1 s.
- Webhook delivery: signed exactly as above, stable event ids, retried with backoff up to 5 times on non-2xx.
- `POST /v1/_control/mode { mode: 'normal' | 'down' }` (`down` → 503 on intents; used by chaos tests later).
- Delays are configurable by env so tests can run fast.

---

## Part E — notification-service (port 4006, DB `cinebook_notification`)
- Consumers: group `notification` on `stream:booking` (`booking.confirmed`, `booking.cancelled`) and on
  `stream:payment` (`payment.refunded`).
- For each: fetch the user's email (`auth /internal/users/:id`), the booking (`/internal/bookings/:id`) and
  show details (`catalog /internal/shows/:id`), then send an email with **nodemailer** over SMTP to Mailpit.
  - **Confirmed:** subject "Your CineBook ticket — <movie>", HTML email in the dot style (inline CSS), an
    inline **QR code** PNG (`qrcode`) encoding the booking id, and a **PDF ticket** attachment (`pdfkit`) with
    movie, theater, screen, seats, time, amount, QR.
  - **Cancelled** and **refunded:** short emails with amounts.
- `notifications(id, event_id UNIQUE, user_id, type, status, error, sent_at)`; the inbox guarantees one
  email per event even when events are delivered twice. SMTP errors → handler throws → retried → DLQ after 5.
- Health: DB + Redis + SMTP connection check.

---

## Part F — contracts, gateway, compose
- `@cinebook/contracts/payment`: `CreatePaymentRequest`, `PaymentDto`, `PaymentStatus`, `PaymentScenario`.
- `payment.routes.ts`: `POST /api/payments` → `user`, rate limit 10/min per user; `GET /api/payments` and
  `GET /api/payments/:id` → `user`. `target: 'SERVICE_PAYMENT_URL'`, `targetDefault: 'http://localhost:4004'`.
- `50-payments.yml` (profile `app`): `payment-service`, `mock-payment-provider`, `notification-service`,
  `mailpit` (`axllent/mailpit`, UI on `${MAILPIT_HOST_PORT:-8025}`, SMTP 1025 internal), plus a `gateway:`
  entry adding `SERVICE_PAYMENT_URL`. Shared `WEBHOOK_SECRET` from the root `.env` with a dev default.
  All images must build for amd64 and arm64.

---

## Part G — Saga tests (`services/booking-service/tests/saga.integration.test.ts` + each service's own suite)
Start in-process: booking (1 instance is enough), payment, mock provider, notification (with a test SMTP
server or nodemailer's stream transport), shared Postgres + Redis (Testcontainers), a fake catalog and a
fake auth `/internal/users/:id`.
1. **Happy path:** hold → pay `ok` → booking CONFIRMED within 5 s → exactly one confirmation email with a
   QR image and a PDF attachment.
2. **Fail:** pay `fail` → payment FAILED, booking FAILED, seats free on the seat map.
3. **Dupe:** pay `dupe` → 5 webhook deliveries, 1 `webhook_events` row, 4 `{ duplicate: true }` responses,
   payment SUCCEEDED once, booking confirmed once, **one** email.
4. **Late payment:** `HOLD_TTL_SEC=2`, pay `slow` (delay 4 s in test) → booking EXPIRED → payment SUCCEEDED
   → `booking.late_payment` → refund → payment REFUNDED → refund email.
5. **Idempotent create:** the same key 10× → 1 payment, 1 provider intent; a different key for the same
   booking → 409 `PAYMENT_EXISTS`.
6. **Security:** wrong signature → 401; timestamp 10 min old → 401; the provider's retries after a 500 eventually succeed.
7. **Cancel → refund:** confirmed booking > 2 h before the show → cancel → REFUNDED + cancellation and refund emails.
8. **Crash mid-saga:** stop the booking consumer, complete a payment, start a new consumer instance →
   the pending `payment.succeeded` is claimed and the booking becomes CONFIRMED.
9. **Provider down:** control mode `down` → 502 `PROVIDER_UNAVAILABLE`, payment FAILED; mode `normal` +
   new key → payment works.
10. Booking FAILED/EXPIRED never becomes CONFIRMED, whatever order the events arrive in.

---

## Part H — ADRs
- `0009-outbox-and-redis-streams.md`: dual-write problem, transactional outbox, why Redis Streams instead of
  RabbitMQ here (one less system; consumer groups, pending lists, claims), at-least-once + inbox = effectively
  once, ordering limits and why the state machine makes handlers order-tolerant, DLQ.
- `0010-saga-choreography-and-compensation.md`: the event flow diagram (Mermaid), compensations (late payment →
  refund; cancel → refund), why choreography instead of an orchestrator at this size.
- `0011-webhook-security-and-dedupe.md`: HMAC signing, timestamp tolerance, event-id dedupe, constant-time compare.

---

## Acceptance criteria (run every one; paste results in the report)
1. Part 0: catalog tests pass, including the TMDB-timeout startup test.
2. `pnpm format:check`, `pnpm check`, `pnpm test:integration` pass for the whole repo.
3. `docker buildx build --platform linux/amd64,linux/arm64` for the 3 new services.
4. `COMPOSE_PROFILES=app ./scripts/dev.sh up --build && ./scripts/wait-for-healthy.sh` → every container healthy
   (12+ services). Leave `TMDB_READ_TOKEN` in place to prove Part 0.1: the catalog must stay healthy.
5. Through the gateway with curl (paste the transcript): demo user holds 2 seats → `POST /api/payments`
   `scenario: ok` → poll `GET /api/bookings/:id` until CONFIRMED (report the time) → open Mailpit
   (`http://localhost:8025`) and confirm the email with QR + PDF (save a screenshot to
   `reports/phase-07-screens/mailpit-ticket.png` and the PDF to `reports/phase-07-screens/ticket.pdf`).
6. Repeat with `fail`, `dupe`, and late payment (temporarily set `HOLD_TTL_SEC=20` on booking via env and use
   `slow` with a 30 s delay, or the test-only delay env) → paste the final booking and payment states.
7. Cancel a confirmed booking → REFUNDED + emails.
8. Stream health: paste `XINFO GROUPS stream:booking`, `XINFO GROUPS stream:payment` (pending 0) and
   `XLEN stream:dlq` (0).
9. Chaos: `docker stop` payment-service, pay with `ok` (expect a clean 503 from the gateway), start it again,
   pay again with a new key → completes. Then stop **booking-1** while a `slow` payment is in flight → the
   booking still becomes CONFIRMED (another replica claims the event).
10. `./scripts/dev.sh down`; `git status --porcelain` shows only owned or granted files.

## Report
Write `reports/phase-07-report.md` using the spec's section 12 template.
