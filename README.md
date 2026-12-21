# CineBook

High-concurrency movie ticket booking built to survive 1,000-user hot-seat stampedes without double bookings, double charges, or lost events.

[![CI](https://github.com/bhaumikkpatel11-cell/cinebook/actions/workflows/ci.yml/badge.svg)](https://github.com/bhaumikkpatel11-cell/cinebook/actions/workflows/ci.yml)
[![E2E](https://github.com/bhaumikkpatel11-cell/cinebook/actions/workflows/e2e.yml/badge.svg)](https://github.com/bhaumikkpatel11-cell/cinebook/actions/workflows/e2e.yml)

<p align="center">
  <img src="docs/screenshots/demo-run.gif" alt="CineBook live 1,000-user hot-seat race demo" width="880" />
</p>

## The problem

1,000 users click the exact same seat at the exact same millisecond.
**Exactly one wins. Nobody is charged twice. Nothing is lost if a service crashes mid-checkout.**

## Results at a glance

All numbers below come from real local runs against the 18-container Docker Compose stack (`16 CPUs / 3.74 GiB Docker RAM limit`). See [load-tests/RESULTS.md](load-tests/RESULTS.md) and [load-tests/CHAOS.md](load-tests/CHAOS.md) for raw summaries and invariant checks.

| Benchmark                                                       | Result                                                                                                                                                    | Notes                                                                                                                                                |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Hot-seat stampede** (k6, 3 × 1,000 VUs released together)     | **1 × `201`, 999 × `409`, 0 other** (all 3 runs)                                                                                                          | `p50` 1.12–1.88 s · `p95` 3.57–4.13 s · 8/8 invariants pass                                                                                          |
| **Live `/demo` race** (1,000 real HTTP holds across 3 replicas) | **Normal (Redis + DB):** 1 / 999 / 0 · `p95` **2,398 ms** (`2.63 s` total)<br>**Redis off (DB alone):** 1 / 999 / 0 · `p95` **6,787 ms** (`7.43 s` total) | Redis fast-path is **2.8× faster**; Postgres still guarantees 0 double bookings alone                                                                |
| **Booking flow** (k6, 50 → 150 VUs, 5 min)                      | **2,876 confirmed** (8.48/s) · **0.00% unexpected errors**                                                                                                | Hold `p95` **202 ms** · Pay `p95` **247 ms** · Hold→Confirmed `p95` **1.80 s**                                                                       |
| **Browse traffic** (k6, 0 → 200 VUs, 4 min)                     | **75,357 reqs** (**312.5 req/s**) · **0.00% errors**                                                                                                      | HTTP `p50` **64.5 ms** · `p95` **574 ms** (single gateway + 3.74 GiB VM)                                                                             |
| **Soak test** (k6, 60 VUs × 15 min)                             | **124,721 reqs** · **1,963 confirmed** · **0 memory leaks**                                                                                               | Every container leveled flat from 7.5 min → 15 min; 8/8 invariants pass                                                                              |
| **Chaos experiments** (7 injected failures)                     | **4/7 PASS · 3 FAIL** (honest scoreboard)                                                                                                                 | Real bug found in #01 & #06: missing `pool.on('error')` crashed 7 containers (0 lost bookings, 0 dupes). #02 real failover `503` = **0.31%** (`<1%`) |
| **Automated tests**                                             | **55** unit test files · **14** Testcontainers suites · **11/12** E2E active tests passing (desktop + Pixel 7)                                            | 1 real axe finding on authenticated ticket header (`Header.tsx:126`, WCAG 2.5.3)                                                                     |
| **Lighthouse Desktop** (after `<canvas>` dot-grid rewrite)      | **`/demo`: 100 Perf / 100 A11y** · **`/admin`: 100 Perf / 100 A11y**                                                                                      | Up from 68 / 64 Perf; TBT `860–960 ms → 0 ms`, DOM nodes cut ~80–90%                                                                                 |

## Live demo

**Live demo: coming soon** (deployment lands in Phase 12).

Public seeded demo account (local Compose defaults — not reused anywhere else):

- **Email:** `demo@cinebook.dev`
- **Password:** `change-me-demo-password` _(configured via `DEMO_PASSWORD` in `services/auth-service/.env`)_

Admin login for local inspection is seeded separately from `ADMIN_EMAIL` / `ADMIN_PASSWORD` in `services/auth-service/.env`.

## Architecture

```mermaid
flowchart TB
  Browser["Browser (React 19 + Vite)"]
  Caddy["Caddy :3000 (SPA + reverse proxy)"]
  GW["gateway :8080\n(ES256 JWT, rate limit, breaker, WS proxy)"]

  subgraph Core["Stateless HTTP services"]
    Auth["auth-service :4001"]
    Catalog["catalog-service :4002"]
    Booking["booking-service :4003 (x3)"]
    Payment["payment-service :4004"]
    Notif["notification-service :4006"]
    RT["realtime-service :4007 (x2)"]
    Provider["mock-payment-provider :4005"]
  end

  subgraph Workers["Background workers (ROLE=worker)"]
    BW["booking-worker (x2)\nexpiry + outbox relay"]
    PW["payment-worker\nreconciliation + outbox relay"]
  end

  subgraph Data["Data plane"]
    PG[("PostgreSQL 17\n1 DB per service")]
    Redis[("Redis 7.4\nlocks · cache · Streams · Socket.IO")]
    Mailpit["Mailpit :8025"]
  end

  Browser -->|HTTP / WS| Caddy --> GW
  GW --> Auth & Catalog & Booking & Payment & RT
  Payment -->|HTTP| Provider
  Provider -->|HMAC webhook| Payment
  Notif -->|SMTP| Mailpit
  Auth & Catalog & Booking & Payment & Notif & BW & PW --> PG
  GW & Catalog & Booking & Payment & Notif & RT & BW & PW --> Redis
```

Key design decisions:

- **Asymmetric gateway auth ([ADR 0001](docs/adr/0001-jwt-asymmetric-keys-and-gateway-auth.md)):** `auth-service` signs short-lived ES256 JWTs; `gateway` and `realtime-service` verify via JWKS and pass trusted internal identity headers (`x-internal-token`).
- **Two-layer seat locking ([ADR 0006](docs/adr/0006-seat-locking-redis-plus-db-constraint.md)):** Atomic Redis Lua locks shed hot-seat contention in `<1 ms`, while Postgres partial unique index `uq_active_seat` enforces correctness even if Redis is down.
- **`READ COMMITTED` + sorted row locks ([ADR 0007](docs/adr/0007-read-committed-with-row-locks.md)):** Deterministic seat ordering and short transactions avoid `SERIALIZABLE` retry storms.
- **Transactional outbox + Redis Streams ([ADR 0009](docs/adr/0009-outbox-and-redis-streams.md)):** State mutations and outbox rows commit atomically; relays publish to consumer groups with `processed_events` deduplication and a DLQ.
- **Choreographed saga + compensating refunds ([ADR 0010](docs/adr/0010-saga-choreography-and-compensation.md)):** Late payments after hold expiry and user cancellations automatically emit refund events.
- **Stateless WebSocket scaling ([ADR 0012](docs/adr/0012-realtime-socketio-redis-adapter.md)):** WebSocket-only Socket.IO with `@socket.io/redis-adapter` scales across replicas with zero sticky sessions.

Full details — data ownership, event catalog, state machines, and failure modes — live in [docs/architecture.md](docs/architecture.md) and the [ADR index](docs/adr/README.md).

## How a booking stays correct

```mermaid
sequenceDiagram
  actor User
  participant GW as Gateway
  participant Book as Booking (x3)
  participant Redis
  participant PG as Postgres
  participant Pay as Payment
  participant Prov as Provider
  participant RT as Realtime / Notif

  User->>GW: POST /api/bookings/hold (Idempotency-Key)
  GW->>Book: Forward verified request
  Book->>Redis: Atomic Lua lock (all-or-nothing)
  Book->>PG: Tx: lazy expire + insert PENDING + booking_seats + outbox
  PG-->>Book: Committed (or 23505 -> 409 SEAT_TAKEN)
  Book-->>User: 201 PENDING (5 min hold)
  Book-)RT: outbox -> stream:booking (booking.held -> seat.locked)

  User->>GW: POST /api/payments (Idempotency-Key)
  GW->>Pay: Create payment intent
  Pay->>PG: Tx: insert CREATED + unique live payment index
  Pay->>Prov: POST /v1/intents
  Prov-->>Pay: HMAC webhook (payment.succeeded, deduped via webhook_events PK)
  Pay->>PG: Tx: update SUCCEEDED + outbox
  Pay-)Book: stream:payment (payment.succeeded)
  Book->>PG: Conditional UPDATE WHERE status = 'PENDING' -> CONFIRMED
  Book-)RT: booking.confirmed -> QR/PDF email + seat.booked
```

- **Three concurrency layers:** (1) Redis Lua fast-path lock, (2) Postgres partial unique index `uq_active_seat (show_id, seat_code) WHERE active`, (3) sorted `FOR UPDATE` row locks inside short `READ COMMITTED` transactions.
- **Lazy + background expiry:** Stale holds are expired inline during the next hold transaction _and_ swept by 2 parallel `booking-worker` instances using `FOR UPDATE SKIP LOCKED`.
- **Idempotency everywhere:** `Idempotency-Key` UUID headers backed by `idempotency_keys` (`(user_id, key)`) prevent duplicate holds and charges; `uq_one_live_payment_per_booking` blocks multiple active payments per booking.
- **Outbox + inbox:** Every event is committed alongside state changes, relayed to Redis Streams, and deduplicated via `processed_events` (and `notifications.event_id UNIQUE` so emails are never sent twice).

## Screenshots

|                         Home                         |                       Live seat map                        |
| :--------------------------------------------------: | :--------------------------------------------------------: |
|     ![Home dark](docs/screenshots/home-dark.png)     | ![Live seat map dark](docs/screenshots/seat-live-dark.png) |
|                     **Checkout**                     |                       **QR ticket**                        |
| ![Checkout dark](docs/screenshots/checkout-dark.png) |      ![Ticket dark](docs/screenshots/ticket-dark.png)      |
|                  **Admin overview**                  |                  **Live 1,000-user demo**                  |
|    ![Admin dark](docs/screenshots/admin-dark.png)    |        ![Demo dark](docs/screenshots/demo-dark.png)        |

### Load test charts

|                 Browse RPS (`0 → 200 VUs`)                 |                Booking flow latency (`50 → 150 VUs`)                 |                  Hot-seat split (`3 × 1,000 VUs`)                  |
| :--------------------------------------------------------: | :------------------------------------------------------------------: | :----------------------------------------------------------------: |
| ![Browse RPS chart](docs/screenshots/chart-browse-rps.png) | ![Booking latency chart](docs/screenshots/chart-booking-latency.png) | ![Hot seat split chart](docs/screenshots/chart-hot-seat-split.png) |

## Tech stack

| Layer                | Technologies                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------ |
| **Frontend**         | React 19, Vite, TypeScript, Tailwind CSS v4, Zustand, TanStack Query, Socket.IO client, `<canvas>` dot grids |
| **API & services**   | Node 24, Express, TypeScript, Zod, Pino, `pg`, `ioredis`, Socket.IO + Redis Adapter                          |
| **Data & messaging** | PostgreSQL 17 (5 isolated databases), Redis 7.4 (locks, cache, rate limit, Streams), Mailpit                 |
| **Infra & proxy**    | Docker Compose (18 containers), Caddy, GitHub Actions (`ci.yml`, `e2e.yml`)                                  |
| **Testing & proof**  | Vitest, Testcontainers, Playwright + `@axe-core/playwright`, k6, custom chaos & invariant scripts            |

## Run it locally

**Prerequisites:** Docker Desktop (≥ 4 GiB RAM recommended), Node.js `>= 24`, `pnpm 9.15.9`, and **Git Bash** (on Windows, run `.sh` scripts via Git Bash rather than PowerShell).

```bash
# 1. Generate local dev keys & .env files (no TMDB key required; falls back to seeded catalog)
./scripts/init-env.sh

# 2. Build and start the full 18-container stack (use Git Bash on Windows)
COMPOSE_PROFILES=app ./scripts/dev.sh up

# 3. Verify health and invariants
./scripts/wait-for-healthy.sh && pnpm invariants
```

- **App:** http://localhost:3000 (live concurrency demo at `/demo`, admin console at `/admin`)
- **API Gateway:** http://localhost:8080/health/ready
- **Mailpit (captured emails):** http://localhost:8025

## Testing

| Layer             | What it verifies                                                                                                                  | Command                                                                            |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| **Static + unit** | Prettier, ESLint, TypeScript, Vitest across monorepo (55 test files + 11 invariant rule tests)                                    | `pnpm format:check && pnpm check && node --test scripts/invariants/rules.test.mjs` |
| **Integration**   | 14 real Testcontainers suites (Postgres + Redis, zero DB mocks): locking, sagas, webhooks, reconciliation, admin, demo            | `pnpm test:integration`                                                            |
| **E2E + A11y**    | Playwright (desktop `1440×900` + Pixel 7) flows, two-browser seat race, payment fail, admin 403, demo 100, `@axe-core/playwright` | `pnpm e2e`                                                                         |
| **Load tests**    | k6 in Docker: `browse`, `booking-flow`, 3 × 1,000-VU `hot-seat`, 15-min `soak` + `docker stats`                                   | `pnpm loadtest <scenario>`                                                         |
| **Chaos tests**   | 7 live fault-injection experiments + 8-rule invariant check after each                                                            | `pnpm chaos all`                                                                   |
| **Invariants**    | Read-only cross-DB & Redis check (no dup seats, matching payments, no stuck rows, clean streams/DLQ/outbox)                       | `pnpm invariants`                                                                  |

## Project structure

```text
apps/
  web/              React 19 SPA (browse, seat map, checkout, ticket, admin, /demo)
  e2e/              Playwright end-to-end + axe accessibility suite (@cinebook/e2e)
packages/
  contracts/        Shared Zod schemas, HTTP & event envelopes
  db/               Postgres pool, transaction helper, migrations
  events/           Transactional outbox, Redis Streams consumer groups, DLQ
  http/             Resilient multi-URL HTTP client, error mapping, middleware
  redis/            Redis client factory & helpers
services/
  gateway/          ES256 JWT auth, rate limiter, circuit breaker, WS proxy
  auth-service/     Signup/login, argon2, rotating refresh cookies, JWKS
  catalog-service/  Movies, theaters, screens, shows (GiST overlap constraint)
  booking-service/  Hold locks, lazy expiry, saga consumer, admin & /demo harness
  payment-service/  Payments, HMAC webhooks, idempotency, reconciliation worker
  notification-service/ Email tickets (QR + PDF) via Mailpit
  realtime-service/ Socket.IO + Redis Adapter broadcasters
  mock-payment-provider/ Simulated provider (ok/fail/slow/dupe/down modes)
load-tests/         k6 scripts, RESULTS.md, CHAOS.md, chart generator
scripts/            dev/init/health scripts, chaos/, invariants/
docs/               architecture.md, adr/ (0001–0014), interview-notes.md, screenshots/
```

## Limitations & next steps

- **Missing `pool.on('error')` handler found by Chaos #01 & #06:** `packages/db/src/index.ts` does not register a pool error listener, and the outbox relay holds an idle transaction while waiting on a stopped Redis (`idle_in_transaction_session_timeout = 10s`). Both caused 7 Node containers to exit cleanly on Postgres restart / Redis kill (zero lost bookings or duplicates, but manual/orchestrator restart was needed). Adding `pool.on('error', ...)`, decoupling Redis publish from the open DB transaction, and `restart: unless-stopped` in Compose are documented as top follow-ups.
- **Single Postgres instance & mock payments:** One Postgres 17 cluster hosts all 5 databases; payments run against `mock-payment-provider` (no real money movement).
- **TMDB availability in India:** Local setups work without a TMDB API key using deterministic fallback movies and generated posters.
- **Scaling to 100× traffic:** Managed Postgres HA + read replicas, partitioning `bookings`/`booking_seats`/`outbox` by show date, sharding hot regions/cities, Kafka/Redpanda for long-retention event replay, and OpenTelemetry + Prometheus + Grafana alerting.

See [docs/interview-notes.md](docs/interview-notes.md) for 19 grounded Q&As covering design trade-offs and scaling.

## Credits

<p align="left">
  <img src="apps/web/public/tmdb/tmdb-logo.svg" alt="TMDB" height="28" />
</p>

This product uses the TMDB API but is not endorsed or certified by TMDB.
