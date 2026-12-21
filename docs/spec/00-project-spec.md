# CineBook — Master Project Spec

> **For the AI agent (Antigravity):** read this whole file before every phase.
> It is the single source of truth. Each phase file (`phase-XX.md`) tells you
> *what to build now*; this file tells you *how everything fits together*.
> If a phase file and this spec disagree, stop and report the conflict.

---

## 1. What we are building

CineBook is a movie ticket booking web app (like BookMyShow) built as a
**portfolio project that shows system design skill**. The one hard problem it solves:

> 1,000 users click the same seat at the same moment. Exactly ONE wins.
> Nobody is charged twice. Nothing is lost if a server crashes halfway.

Users browse movies (real data from TMDB), pick a show, pick seats on a live
seat map, hold them for 5 minutes, pay through a simulated payment provider,
and get a QR ticket. Admins manage shows and watch live system metrics.
A public **System demo** page fires 1,000 concurrent bookings at one seat and
shows the result live.

**Non-goals:** real payments, real emails to strangers, mobile apps, food
ordering, reviews, recommendations.

---

## 2. Locked tech stack (do not change)

| Layer | Choice |
|---|---|
| Language | TypeScript everywhere, `strict: true`, ESM (`"type": "module"`) |
| Runtime | Node.js 24 LTS |
| Package manager | pnpm 9 workspaces + Turborepo |
| Backend | Express 5, Zod validation, `pg` (raw SQL, no ORM), `node-pg-migrate` |
| Database | PostgreSQL 17 — **one database per service** on one server |
| Cache / locks / events | Redis 7.4 via `ioredis` — Lua scripts, cache, rate limit, **Redis Streams** for events, Socket.IO adapter |
| Realtime | Socket.IO 4 + `@socket.io/redis-adapter` |
| Auth | JWT access token (15 min) + rotating refresh token (7 days, httpOnly cookie), argon2 |
| Frontend | React 19 + TypeScript + Vite, React Router 7, TanStack Query 5, Zustand, Tailwind CSS 4, Motion (`motion/react`) |
| Testing | Vitest, Supertest, Testcontainers (real Postgres/Redis, no DB mocks), k6, Playwright (smoke only) |
| Logging | Pino (JSON) with `x-request-id` propagated across services |
| Infra | Docker, Docker Compose, Caddy (reverse proxy + HTTPS), GitHub Actions |
| Hosting | Oracle Cloud Always Free ARM VM (images built for `linux/arm64` and `linux/amd64`) |
| Movie data | TMDB API (free, non-commercial, attribution required) |

Do not add other databases, queues (no RabbitMQ/Kafka), ORMs, or UI kits.
Small utility libraries are fine if you justify them in the report.

---

## 3. Architecture

```
Browser (React)
   │ HTTPS + WebSocket
Caddy ──► gateway :8080  (JWT check, rate limit, request-id, routing, socket proxy)
            │  internal HTTP (x-user-id, x-user-role, x-internal-token headers)
   ┌────────┼─────────────┬──────────────────┬──────────────┐
 auth :4001  catalog :4002  booking :4003 (×3)  payment :4004 ◄── webhook ── mock-provider :4005
 (pg:auth)   (pg:catalog    (pg:booking          (pg:payment)
              + redis cache) + redis locks)
                                │                    │
                                └──► Redis Streams ◄─┘   (written by outbox relays)
                                        │
                       ┌────────────────┼──────────────────┐
              notification :4006   expiry worker     reconcile worker
```

### Ground rules
1. **A service never reads another service's database.** Sync calls go over
   HTTP to `/internal/*` routes; async communication goes through Redis Streams.
2. **Postgres is the truth. Redis is an optimization.** If Redis dies, bookings
   stay correct (slower, more 409s); the partial unique index still blocks
   double booking.
3. **Every state change that other services care about writes an outbox row
   in the same transaction.** A relay publishes outbox rows to Redis Streams.
4. **Every consumer is idempotent** (`processed_events` table, `event_id` unique).
5. **Every POST that creates money or bookings takes an `Idempotency-Key` header.**
6. **Services are stateless.** Booking runs as 3 replicas and must stay correct.
7. **No HTTP or payment calls inside a DB transaction.** Keep transactions short.
8. **The gateway is the only public entry point.** Services trust identity
   headers only when `x-internal-token` matches `INTERNAL_TOKEN`.

### Ports
| Service | Port | DB |
|---|---|---|
| web (Vite dev) | 5173 | — |
| gateway | 8080 | — |
| auth-service | 4001 | `cinebook_auth` |
| catalog-service | 4002 | `cinebook_catalog` |
| booking-service | 4003 | `cinebook_booking` |
| payment-service | 4004 | `cinebook_payment` |
| mock-payment-provider | 4005 | — (in-memory) |
| notification-service | 4006 | `cinebook_notification` |
| mailpit (dev inbox UI / SMTP) | 8025 / 1025 | — |
| realtime-service (×2) | 4007 | — (Redis only) |
| booking-worker (×2, same image as booking, `ROLE=worker`) | — | `cinebook_booking` |
| payment-worker (same image as payment, `ROLE=worker`) | — | `cinebook_payment` |
| postgres | 5432 | |
| redis | 6379 | |

---

## 4. Repository layout and file ownership

```
cinebook/
├── apps/web/                       React frontend
│   └── src/
│       ├── app/                    shell, providers, router registry (Phase 4)
│       ├── design/                 tokens, fonts, base components (Phase 4)
│       └── features/<name>/        one folder per feature, each with routes.tsx
├── services/<name>/                one folder per service
│   ├── src/  migrations/  tests/  Dockerfile  .env.example  package.json
├── packages/                       shared code (@cinebook/*)
│   ├── config/  logger/  http/  db/  redis/  events/  contracts/  testing/
├── infra/
│   ├── compose/NN-<name>.yml       one compose file PER PHASE (auto-merged)
│   ├── postgres/init/              DB creation scripts
│   └── caddy/
├── scripts/                        dev.sh, compose helpers
├── load-tests/                     k6 scripts + results
├── docs/
│   ├── spec/00-project-spec.md     THIS FILE (owned by the human)
│   ├── phases/phase-XX.md          phase instructions (owned by the human)
│   ├── design/                     exported design screens (owned by the human)
│   └── adr/                        architecture decision records
└── reports/phase-XX-report.md      written by the agent at the end of each phase
```

### THE OWNERSHIP RULE (most important rule of the project)
- Each phase file lists the exact files and folders it **owns**.
- A phase may **create and edit only its own files**. It must **never edit a
  file owned by an earlier phase**, even to fix a bug or add one line.
- If you believe an earlier file must change, **do not change it**. Write it
  under "Requested changes to earlier phases" in your report and work around
  it inside your own files. The human will reply with a FIX file if needed.
- Shared things are extended by **adding new files**, never by editing:

| Shared thing | How a later phase extends it |
|---|---|
| Docker Compose | add `infra/compose/NN-<phase>.yml`; `scripts/dev.sh` merges every file in that folder in name order |
| Gateway routes | add `services/gateway/src/routes.d/<service>.routes.ts`; the gateway loads every file in that folder at startup |
| Frontend routes and nav | add `apps/web/src/features/<feature>/routes.tsx`; the app collects them with `import.meta.glob` |
| Shared contracts (Zod schemas, types) | add `packages/contracts/src/<domain>.ts`; imported as `@cinebook/contracts/<domain>` (subpath exports, no index file to edit) |
| Database | each service has its own DB and its own `migrations/` folder |
| Env vars | each service has its own `.env.example` |
| CI | `.github/workflows/ci.yml` runs Turborepo across the whole workspace, so new packages are picked up automatically |
| Docs | add new files in `docs/adr/`; never edit spec or phase files |
| `pnpm-lock.yaml` and dependency lists | generated: any phase may run `pnpm add`/`pnpm remove` on a package it works in, which updates that package's `dependencies`/`devDependencies` and the lockfile. Never hand-edit other fields of an earlier phase's `package.json` |

---

## 5. Shared conventions

- **Error shape** for every non-2xx response:
  `{ "error": { "code": "SEAT_TAKEN", "message": "Human text", "requestId": "…", "details"?: any } }`
- **HTTP status use:** 400 validation · 401 no or invalid token · 403 not allowed ·
  404 not found · 409 conflict (seat taken, idempotency in progress, version clash) ·
  422 idempotency key reused with a different body · 429 rate limited · 503 dependency down.
- **IDs:** UUID v7 (time-ordered) generated in the app (`uuidv7` package).
- **Money:** integers in paise (`64000` = ₹640). Never floats.
- **Time:** `timestamptz` in DB, ISO-8601 strings in JSON, `Asia/Kolkata` for display only.
  The hold countdown always comes from the server's `expires_at`.
- **Health:** every service exposes `GET /health/live` and `GET /health/ready`
  (ready checks DB and Redis).
- **Graceful shutdown:** on SIGTERM stop accepting requests, finish in-flight
  work (max 10 s), close DB, Redis and stream consumers, then exit.
- **Timeouts:** HTTP clients 3 s, `statement_timeout` 5 s, `lock_timeout` 3 s.
- **Retries:** only for idempotent calls; exponential backoff + jitter; max 3.
  Retry DB transactions on SQLSTATE `40P01` (deadlock) and `40001` (serialization).
- **Lock ordering:** always sort seat codes ascending before locking anything.
- **Logging:** Pino JSON, always include `requestId`, `service`, and `userId` when known.
  Never log tokens, passwords or full card-like values.
- **Validation:** every request body, query and param goes through Zod.
- **SQL:** parameterized queries only.
- **Code style:** ESLint flat config + Prettier; no `any` without a comment explaining why.
- **Tests:** unit tests next to the code (`*.test.ts`); integration tests in
  `tests/` with Testcontainers.

---

## 6. Domain model

### Seat codes and layout
A screen's layout is JSON stored in catalog:
```json
{ "rows": ["A","B",…,"L"], "seatsPerRow": 18, "aisleAfter": [4, 14],
  "tiers": [ {"name":"CLASSIC","rows":["A","B","C","D"],"price":20000},
             {"name":"PRIME","rows":["E",…,"J"],"price":32000},
             {"name":"RECLINER","rows":["K","L"],"price":55000} ],
  "blocked": ["A1"] }
```
Seat code = row + number, for example `F7`.

### Booking state machine
```
PENDING --(payment ok)--> CONFIRMED --(cancel, >2 h before show)--> CANCELLED
   |  \--(payment fail)--> FAILED
   |  \--(user releases hold)--> CANCELLED   (no payment, so no refund)
   \----(hold expired)---> EXPIRED
```
Terminal: FAILED, EXPIRED, CANCELLED. Illegal transitions are rejected in code
**and** by conditional SQL (`UPDATE … WHERE status = 'PENDING'`) **and** by a CHECK constraint.

### Key tables (booking-service)
```sql
bookings(id uuid pk, user_id uuid, show_id uuid, status text, total_paise int,
         expires_at timestamptz, version int, created_at, updated_at,
         CHECK (status IN ('PENDING','CONFIRMED','FAILED','EXPIRED','CANCELLED')))
booking_seats(id uuid pk, booking_id uuid fk, show_id uuid, seat_code text,
              price_paise int, active boolean)
CREATE UNIQUE INDEX uq_active_seat ON booking_seats(show_id, seat_code) WHERE active;
idempotency_keys(user_id, key, request_hash, status, response_code,
                 response_body jsonb, created_at, UNIQUE(user_id, key))
outbox(id uuid pk, aggregate_id uuid, type text, payload jsonb,
       created_at timestamptz, published_at timestamptz)
processed_events(event_id uuid pk, processed_at timestamptz)
```

### Hold algorithm (booking-service, the core)
1. Validate; sort seat codes; check every seat exists and is not blocked (layout from catalog, cached in Redis).
2. Generate the booking id (UUID v7) first. Redis Lua script checks every
   `seat:{showId}:{code}` key and, only if none exists, sets all of them to the booking id
   with `PX = hold TTL` (same TTL as the DB hold, so Redis never outlives the truth).
   Any taken → set nothing → 409 `SEAT_TAKEN` with the taken codes.
   Redis unreachable → skip this step (log + metric); the DB still guarantees correctness.
3. DB transaction (READ COMMITTED): **lazy expiry** first (mark PENDING bookings on these seats
   whose `expires_at < now()` as EXPIRED and their seats inactive, locking rows in seat-code order),
   then insert booking (PENDING, `expires_at = now() + 5 min`, price snapshot) + booking_seats
   (`active = true`, sorted by seat code) + outbox `booking.held`.
   Unique violation `23505` → release this booking's Redis keys → 409.
4. Commit → respond 201 with the booking and `expiresAt`.
5. Seat state for the map is read from **Postgres** (active booking_seats), never from Redis alone.
6. Release: Lua script deletes a key only if its value equals this booking's id.

---

## 7. API catalog (public, through the gateway at `/api`)

| Method & path | Service | Auth | Notes |
|---|---|---|---|
| POST `/api/auth/signup` | auth | — | rate limited |
| POST `/api/auth/login` | auth | — | rate limited; sets refresh cookie |
| POST `/api/auth/refresh` | auth | cookie | rotates the refresh token |
| POST `/api/auth/logout` | auth | user | |
| GET `/api/auth/me` | auth | user | |
| GET `/api/cities` | catalog | — | cached |
| GET `/api/movies?city&genre&q&cursor` | catalog | — | cached, cursor paging, ETag |
| GET `/api/movies/:id` | catalog | — | |
| GET `/api/movies/:id/shows?city&date` | catalog | — | grouped by theater |
| GET `/api/shows/:id` | catalog | — | show + screen layout + prices |
| GET `/api/shows/:id/seats` | booking | optional | `{ booked: [], held: [], mine: [] }` |
| GET `/api/availability?showIds=a,b,c` | booking | — | per show: `AVAILABLE` / `FILLING_FAST` / `SOLD_OUT` + seats left |
| POST `/api/bookings/hold` | booking | user | Idempotency-Key required |
| DELETE `/api/bookings/:id/hold` | booking | owner | release seats early |
| GET `/api/bookings/:id` | booking | owner | |
| GET `/api/me/bookings?status` | booking | user | |
| POST `/api/bookings/:id/cancel` | booking | owner | CONFIRMED only; triggers refund |
| POST `/api/payments` | payment | owner | Idempotency-Key; body `{ bookingId, scenario }` |
| GET `/api/payments/:id` | payment | owner | |
| POST `/api/demo/race` | booking | — | strict rate limit; runs the 1,000-request race on a demo show |
| GET `/api/admin/stats` | booking + payment | admin | KPIs |
| GET `/api/admin/health` | gateway | admin | fan-out to every `/health/ready` |
| CRUD `/api/admin/{movies,theaters,screens,shows}` | catalog | admin | optimistic locking via `version` |

Payment scenarios: `ok` · `fail` · `slow` (webhook after 8 s) · `dupe` (same webhook sent 5 times).

## 8. Event catalog (Redis Streams)

Stream names: `stream:booking`, `stream:payment`. Every event:
`{ eventId (uuid v7), type, occurredAt, aggregateId, payload, version: 1 }`,
validated by Zod schemas in `@cinebook/contracts/events`.

| Event | Producer | Consumers |
|---|---|---|
| `booking.held` | booking | realtime fan-out |
| `booking.confirmed` | booking | notification, realtime |
| `booking.failed` / `booking.expired` | booking | realtime |
| `booking.released` | booking | realtime (user released a PENDING hold; no refund) |
| `booking.cancelled` | booking | payment (refund), notification, realtime |
| `booking.late_payment` | booking | payment (refund: money arrived after the hold expired) |
| `payment.succeeded` / `payment.failed` | payment | booking (saga) |
| `payment.refunded` | payment | notification |

Payment statuses: `CREATED → PROCESSING → SUCCEEDED | FAILED`, then `SUCCEEDED → REFUND_PENDING → REFUNDED`.
At most one non-failed payment per booking (partial unique index).
Mock provider scenarios: `ok`, `fail`, `slow` (webhook after 8 s), `dupe` (same webhook 5×), `lost` (no webhook; reconciliation finds it in Phase 9).
Emails go to **Mailpit** (a local fake inbox with a web UI) in development.

Consumer groups, `XREADGROUP` with `BLOCK`, `XACK` after commit, `XAUTOCLAIM`
for stuck messages, dead-letter stream `stream:dlq` after 5 failed attempts.

## 9. Realtime
**realtime-service** (Socket.IO 4, `@socket.io/redis-adapter`, 2 instances) consumes `stream:booking`
in one consumer group and broadcasts through the Redis adapter, so every instance's clients get every event.
Clients connect through the gateway at `/socket.io` with **WebSocket transport only** (no sticky sessions needed).
Room per show: `show:{showId}` (join with `{ showId }`). Server events:
`seat.locked`, `seat.released`, `seat.booked` with `{ showId, seats: string[], at }`, and
`show.viewers` with `{ showId, count }` (real number of connected viewers across all instances).
On reconnect the client refetches `/api/shows/:id/seats` because events may be missed; while disconnected it falls back to polling.

---

## 10. Design system (the frontend must match the approved design)

The approved screens are exported to `docs/design/` (HTML + PNG). Match them closely.

**Style:** dot-matrix. Dot-font headings, dot-grid backgrounds, dot-pattern posters,
ASCII-art illustrations, jelly seats. Dark and light themes, toggled by a button,
remembered in localStorage, defaulting to the OS setting.

**Fonts (Google Fonts):** `Doto` 700/900 for display headings, numbers and timers ·
`Inter` 400–700 for body/UI · `JetBrains Mono` 400/600 for logs, codes and ASCII art.

**Color tokens**
| Token | Dark | Light |
|---|---|---|
| bg | `#0B0C0E` | `#F3F3F1` |
| surface | `#15171A` | `#FFFFFF` |
| surface2 | `#1E2125` | `#E9E9E6` |
| line | `rgba(255,255,255,.09)` | `rgba(0,0,0,.09)` |
| text | `#F2F3F5` | `#141416` |
| muted | `#A1A7AE` | `#585D65` |
| dot (bg grid) | `rgba(255,255,255,.06)` | `rgba(0,0,0,.07)` |
| green (success / your pick) | `#3DDC84` (ink `#04170B`) | `#137A3F` (ink `#FFFFFF`) |
| cyan (ASCII art, screen) | `#5EE6F2` | `#0A7F8D` |
| amber (held / filling fast) | `#F5B940` | `#C98A1E` |
| red (errors / 409) | `#FF7A6B` | `#C2412D` |
| btn / btnInk | `#F2F3F5` / `#0B0C0E` | `#141416` / `#FFFFFF` |

**Shape:** cards radius 22–32 px, pills fully rounded, 44 px minimum touch target.
Page background: `radial-gradient(dot 1px, transparent 1.3px)` at 14 px spacing.

**Signature components**
- `DotHeading`: Doto 900, uppercase.
- `DotPoster`: colored dot pattern (radial-gradient 1.6 px dots on a 9 px grid) with
  a title plate; used when no TMDB poster has loaded and as the hover overlay.
- `AsciiArt`: procedurally generated ASCII (film reel on home, seat on login) in JetBrains Mono, cyan glow.
- `Seat`: 30×28, radius `11 11 8 8`. Available = dotted outline; selected = green
  glossy with inner highlight + `jelly` animation; held by others = amber dots + pulse;
  sold = flat grey with ×. States must differ in lightness, not only hue.
- `HoldTimer`: Doto digits + 30-dot progress bar that turns red under 60 s.
- `PixelCheck`: 9×9 dot check mark (ticket success).
- `DotQR`: QR code drawn as dots.
- `DotBarChart`: columns of dots (admin).
- `RaceGrid`: 1,000 dots (demo page).

**Animations (Motion + CSS keyframes)**
| Name | Where | Spec |
|---|---|---|
| jelly | seat selected | 550 ms, scale 1 → (1.25, .78) → (.82, 1.18) → (1.1, .92) → 1, ease-out |
| pulse | held seats | opacity 1 ↔ .45, 1.8 s loop |
| rise | cards on page load | translateY 18 px → 0 + fade, 600 ms, 70 ms stagger |
| spin | ASCII film reel | 360° in 40 s, linear loop |
| pop | ticket check mark | scale .4 → 1.12 → 1, 600 ms |
| blink | live dots | opacity 1 ↔ .35, 1.6 s loop |
All motion stops under `prefers-reduced-motion: reduce`.

**Screens:** Home · Movie & showtimes · Seat selection · Checkout · Ticket & My bookings ·
Sign in / Create account · Admin dashboard · System demo. Footer must show:
"This product uses the TMDB API but is not endorsed or certified by TMDB." plus the TMDB logo on an About/Credits page.

---

## 11. Phase plan

| # | Phase | Builds |
|---|---|---|
| 1 | Foundation | monorepo, shared packages, Postgres + Redis in compose, CI |
| 2 | Auth + Gateway | auth-service, gateway with JWT, rate limit, route registry |
| 3 | Catalog | catalog-service, TMDB sync, seeded theaters and shows, Redis cache |
| 4 | Frontend foundation | design system, app shell, Home, Movie, Sign in pages |
| 5 | Booking core ★ | hold/release, idempotency, locks, concurrency + deadlock tests |
| 6 | Seat selection UI | seat map, hold flow, hold timer, availability chips |
| 7 | Payments + saga (backend) | payment-service, mock provider, outbox relay, streams, inbox, notifications |
| 8 | Checkout, ticket & bookings UI | checkout page, payment outcomes, QR ticket, my bookings, cancel |
| 9 | Realtime + workers | Socket.IO live seats, expiry worker, reconciliation worker |
| 10 | Admin + demo | admin dashboard, stats, system demo race |
| 11 | Prove & document | k6 load tests, chaos tests + invariant checker, Playwright E2E, CI, perf polish, README |
| 12 | Deploy | Oracle Cloud VM (Singapore), Caddy HTTPS, CI/CD, backups, live demo link |

---

## 12. How every phase ends — the report

At the end of every phase, create `reports/phase-XX-report.md` with exactly these sections:

```markdown
# Phase XX report

## 1. Summary
What was built, in 3–6 bullets.

## 2. Files created
Full list of paths (tree form is fine).

## 3. Files outside my ownership that I touched
Must be "None". If not none, explain why.

## 4. Commands run and results
For each acceptance command: the command, pass/fail, and the last ~15 lines of output.

## 5. Tests
Counts (passed/failed/skipped) per package, plus the names of the key tests.

## 6. Deviations from the spec or phase file
Anything done differently, and why.

## 7. Requested changes to earlier phases
Bugs or gaps found in earlier phases' files (do NOT fix them yourself).

## 8. Open questions / risks
Anything unclear or fragile.

## 9. How to run what this phase built
Copy-paste steps for a human.
```

Do not claim a command passed unless you ran it and saw it pass.
