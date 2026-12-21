# CineBook Architecture

This document expands on the overview in [README.md](../README.md) with data ownership, event contracts, state machines, and failure-handling paths.

## 1. Component diagram

```mermaid
flowchart TB
  Browser["Browser (React 19 + Vite)"]
  Caddy["Caddy :3000 (SPA + reverse proxy)"]
  GW["gateway :8080\n(ES256 JWT, rate limit, breaker, WS proxy)"]

  subgraph Core["Stateless HTTP services"]
    Auth["auth-service :4001"]
    Catalog["catalog-service :4002"]
    Booking["booking-service :4003 (x3 replicas)"]
    Payment["payment-service :4004"]
    Notif["notification-service :4006"]
    RT["realtime-service :4007 (x2 replicas)"]
    Provider["mock-payment-provider :4005"]
  end

  subgraph Workers["Background workers (ROLE=worker)"]
    BW["booking-worker (x2)\nexpiry + outbox relay"]
    PW["payment-worker\nreconciliation + outbox relay"]
  end

  subgraph Data["Data plane"]
    PG[("PostgreSQL 17\n(1 database per service)")]
    Redis[("Redis 7.4\nlocks · cache · rate limit · Streams · Socket.IO")]
    Mailpit["Mailpit :8025 / :1025"]
  end

  Browser -->|HTTPS / WSS| Caddy --> GW
  GW --> Auth & Catalog & Booking & Payment & RT
  Provider -->|HMAC webhook| Payment
  Payment -->|HTTP| Provider
  Notif -->|SMTP| Mailpit
  Auth & Catalog & Booking & Payment & Notif & BW & PW --> PG
  GW & Catalog & Booking & Payment & Notif & RT & BW & PW --> Redis
```

## 2. Data ownership (database per service)

No service reads another service's database. Sync calls go over internal HTTP routes guarded by `x-internal-token`; async communication flows through Redis Streams.

| Service                 | Database                | Primary tables                                                                 |
| ----------------------- | ----------------------- | ------------------------------------------------------------------------------ |
| `auth-service`          | `cinebook_auth`         | `users`, `refresh_tokens`                                                      |
| `catalog-service`       | `cinebook_catalog`      | `cities`, `movies`, `theaters`, `screens`, `shows`                             |
| `booking-service`       | `cinebook_booking`      | `bookings`, `booking_seats`, `idempotency_keys`, `outbox`, `processed_events`  |
| `payment-service`       | `cinebook_payment`      | `payments`, `webhook_events`, `idempotency_keys`, `outbox`, `processed_events` |
| `notification-service`  | `cinebook_notification` | `notifications`, `processed_events`                                            |
| `realtime-service`      | none (Redis only)       | Redis Streams consumer group + Socket.IO adapter pub/sub                       |
| `mock-payment-provider` | none (in-memory)        | intents, refunds, control mode (`normal` / `down`)                             |

## 3. Event catalog (Redis Streams)

Every envelope is `{ eventId (uuid v7), type, version: 1, occurredAt, aggregateId, payload }`, validated via Zod in `@cinebook/contracts/events`.

| Stream           | Event type             | Producer                             | Consumers                             | Effect                                                                                                |
| ---------------- | ---------------------- | ------------------------------------ | ------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `stream:booking` | `booking.held`         | `booking-service`                    | `realtime`                            | Broadcasts `seat.locked` to `show:{showId}`.                                                          |
| `stream:booking` | `booking.confirmed`    | `booking-service`                    | `notification`, `realtime`            | Emails QR + PDF ticket; broadcasts `seat.booked`.                                                     |
| `stream:booking` | `booking.failed`       | `booking-service`                    | `realtime`                            | Broadcasts `seat.released`.                                                                           |
| `stream:booking` | `booking.expired`      | `booking-service` / `booking-worker` | `realtime`                            | Broadcasts `seat.released`.                                                                           |
| `stream:booking` | `booking.released`     | `booking-service`                    | `realtime`                            | Broadcasts `seat.released` (user released hold).                                                      |
| `stream:booking` | `booking.cancelled`    | `booking-service`                    | `payment`, `notification`, `realtime` | Triggers refund, sends cancellation email, broadcasts `seat.released`.                                |
| `stream:booking` | `booking.late_payment` | `booking-service`                    | `payment`                             | Triggers automatic compensating refund for money arriving after expiry.                               |
| `stream:payment` | `payment.succeeded`    | `payment-service`                    | `booking`                             | Confirms `PENDING` booking or emits `booking.late_payment` if already `EXPIRED`/`CANCELLED`/`FAILED`. |
| `stream:payment` | `payment.failed`       | `payment-service`                    | `booking`                             | Marks `PENDING` booking `FAILED` and frees seats.                                                     |
| `stream:payment` | `payment.refunded`     | `payment-service`                    | `notification`                        | Sends refund confirmation email.                                                                      |

Failed stream messages retry up to 5 attempts via `XAUTOCLAIM` before moving to `stream:dlq`. Admins can inspect, replay, or discard DLQ entries from `/admin/health`.

## 4. State machines

### Booking

```mermaid
stateDiagram-v2
  [*] --> PENDING: hold (Redis Lua + DB insert)
  PENDING --> CONFIRMED: payment.succeeded
  PENDING --> FAILED: payment.failed
  PENDING --> EXPIRED: hold TTL elapsed (lazy or worker)
  PENDING --> CANCELLED: user releases hold
  CONFIRMED --> CANCELLED: user cancels (>2h before show)
  FAILED --> [*]
  EXPIRED --> [*]
  CANCELLED --> [*]
```

Illegal transitions are prevented in code, by conditional `UPDATE ... WHERE status = ...`, and by a PostgreSQL `CHECK` constraint.

### Payment

```mermaid
stateDiagram-v2
  [*] --> CREATED: POST /api/payments
  CREATED --> PROCESSING: provider intent created
  PROCESSING --> SUCCEEDED: webhook payment.succeeded
  PROCESSING --> FAILED: webhook payment.failed
  SUCCEEDED --> REFUND_PENDING: booking.cancelled or booking.late_payment
  REFUND_PENDING --> REFUNDED: refund webhook confirmed
  FAILED --> [*]
  REFUNDED --> [*]
```

Partial unique index `uq_one_live_payment_per_booking` (`WHERE status <> 'FAILED'`) prevents more than one active or completed payment per booking.

## 5. Failure modes & recovery

| Failure                            | Detection                                           | Recovery                                                                                                                                                                                                                                                                                                                                                     | Evidence                                       |
| ---------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| Redis unavailable                  | Command timeout (250 ms)                            | Gateway rate limit fails open (ADR 0002); catalog falls back to Postgres; booking bypasses Lua lock and relies on `uq_active_seat` (ADR 0006). _(Note: Chaos #01 uncovered an ungranted crash bug in `packages/db/src/index.ts` — missing `pool.on('error')` plus outbox relay holding an idle DB tx during Redis timeout — see `load-tests/CHAOS.md` #01.)_ | `load-tests/CHAOS.md` #01, `/demo` `redis-off` |
| Booking replica crashes            | Gateway connect/GET-timeout error & circuit breaker | Gateway fails over to remaining healthy replicas (`0.31%` `503`s during replica kill); `payment-service` and `catalog-service` use multi-URL failover clients.                                                                                                                                                                                               | `load-tests/CHAOS.md` #02                      |
| `payment-service` crashes mid-saga | Outbox / stream lag & reconciliation                | Pending provider webhooks retry; `payment-worker` reconciles intents via 4 rules under `lock:reconcile` (ADR 0013).                                                                                                                                                                                                                                          | `load-tests/CHAOS.md` #03                      |
| Payment provider down              | HTTP 5xx / timeout                                  | `payment-service` returns clean `502 PROVIDER_UNAVAILABLE`, marks payment `FAILED`, user can retry with a new key.                                                                                                                                                                                                                                           | `load-tests/CHAOS.md` #04                      |
| `notification-service` crashes     | Stream lag on `stream:booking`                      | Messages stay in consumer group until restart; `notifications.event_id` unique constraint + `processed_events` prevent duplicate emails.                                                                                                                                                                                                                     | `load-tests/CHAOS.md` #05                      |
| PostgreSQL restarts                | `/health/ready` fails                               | Postgres recovers in `13 s` with zero lost confirmed bookings. _(Note: Chaos #06 uncovered the same missing `pool.on('error')` listener in `packages/db/src/index.ts`, which exited 7 Node containers on `57P01` disconnect until restarted — see `load-tests/CHAOS.md` #06.)_                                                                               | `load-tests/CHAOS.md` #06                      |
| Realtime replica crashes           | WebSocket disconnect                                | Client reconnects via gateway to surviving `realtime` replica, rejoins room, and refetches `/api/shows/:id/seats`.                                                                                                                                                                                                                                           | `load-tests/CHAOS.md` #07                      |
| Duplicate payment webhook          | `webhook_events` PK conflict                        | Duplicate webhooks are ignored cleanly; booking confirms at most once.                                                                                                                                                                                                                                                                                       | `saga.integration.test.ts` #3                  |
| Lost payment webhook               | `payment-worker` Rule 1                             | Polls provider `/v1/intents?reference=` and replays outcome via `src/webhooks/apply.ts`.                                                                                                                                                                                                                                                                     | `reconcile.integration.test.ts` #7–8           |
