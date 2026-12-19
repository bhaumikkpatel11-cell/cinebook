# Phase 05 — Booking core ★ (seat holds, locks, idempotency, concurrency proof)

> Read `docs/spec/00-project-spec.md` fully first. **The spec was updated for this
> phase; replace your copy of `docs/spec/00-project-spec.md` with the new one before starting.**
> The changes are in section 6 (state machine: a user can release a PENDING hold → CANCELLED;
> hold algorithm: booking id as the Redis lock value, Redis TTL = hold TTL, lazy expiry),
> section 7 (`/api/availability`, `mine` in the seat map) and section 8 (`booking.released`).
>
> This is the most important phase of the project. Correctness beats speed. Every guarantee
> below must be proven by a test.

## Goal
1. **booking-service** with seat holds that stay correct under extreme concurrency:
   Redis Lua lock (fast path) + Postgres partial unique index (final guard) + row locks
   for state transitions + lazy expiry + idempotency keys + transactional outbox rows.
2. Seat map, availability, release, cancel, my-bookings APIs.
3. State-transition functions (confirm / fail / expire / cancel) used by Phases 7 and 8.
4. **Three booking replicas** behind the gateway with round-robin load balancing.
5. Tests that prove: 1,000 concurrent requests for one seat → exactly 1 winner, with or
   without Redis, across 3 instances; no deadlocks; idempotent retries; race-safe transitions.
6. Part 0: realistic show start times in the catalog generator.

## Files this phase OWNS
```
/services/booking-service/**
/packages/contracts/src/booking.ts
/packages/contracts/src/booking.test.ts
/services/gateway/src/routes.d/booking.routes.ts
/infra/compose/40-booking.yml
/docs/adr/0006-seat-locking-redis-plus-db-constraint.md
/docs/adr/0007-read-committed-with-row-locks.md
/docs/adr/0008-idempotency-keys.md
/reports/phase-05-report.md
/pnpm-lock.yaml                          (through pnpm only)
```
### Part 0 grants (only these, only as described)
```
/services/catalog-service/src/shows/generator.ts  (+ its unit/integration tests)
/services/gateway/src/routes/types.ts             multiple upstream URLs
/services/gateway/src/routes/registry.ts (+ test) multiple upstream URLs
/services/gateway/src/app.ts                      round-robin + per-upstream breaker + x-served-by passthrough
/services/gateway/src/middleware/circuit-breaker.ts (+ test)  only if needed for per-upstream keys
/services/gateway/tests/gateway.integration.test.ts  add the round-robin test
```

---

## Part 0
### 0.1 Show times on 5-minute marks (catalog)
The generator produced times like 11:31 AM and 6:08 PM, which real cinemas never show,
and two screens in the same theater started the same movie at the same minute.
- Round every slot start **up** to the next 5-minute mark (Asia/Kolkata).
- Stagger screens: screen *n* in a theater starts its first slot at `09:00 + (n × 15 min)`.
- Avoid the same movie starting at the same time in two screens of one theater (move the
  later one to the next slot or pick another movie).
- Update unit tests (every start minute % 5 === 0) and keep every existing test passing.
  Existing generated shows in dev DBs can be reset with `./scripts/dev.sh reset`.

### 0.2 Gateway: multiple upstreams (load balancing)
- A route's target env var (and `targetDefault`) may contain a **comma-separated list** of
  base URLs. The gateway round-robins across them.
- The circuit breaker becomes **per upstream URL**: an open upstream is skipped; if all are
  open → 503 `SERVICE_UNAVAILABLE`.
- Pass through the upstream's `x-served-by` response header unchanged.
- Add a gateway integration test: 3 fake upstreams → 30 requests hit each about 10 times;
  stop one → traffic continues on the other two with no client-visible errors after the
  breaker opens.

---

## Part A — booking-service (port 4003, DB `cinebook_booking`)
### Config (`.env.example`)
`PORT=4003`, `INSTANCE_ID=booking-local`, `DATABASE_URL`, `REDIS_URL`, `INTERNAL_TOKEN`,
`CATALOG_URL=http://localhost:4002`, `HOLD_TTL_SEC=300`, `MAX_SEATS_PER_BOOKING=6`,
`BOOKING_CUTOFF_MIN=10` (no new holds within 10 min of show start),
`CANCEL_WINDOW_MIN=120`, `REDIS_LOCK_TIMEOUT_MS=200`, `LOG_LEVEL`.
Every response carries `x-served-by: <INSTANCE_ID>`.

### Migrations
```sql
bookings(
  id uuid PK, user_id uuid NOT NULL, show_id uuid NOT NULL,
  show_starts_at timestamptz NOT NULL,              -- snapshot from catalog
  status text NOT NULL CHECK (status IN ('PENDING','CONFIRMED','FAILED','EXPIRED','CANCELLED')),
  total_paise int NOT NULL CHECK (total_paise >= 0),
  expires_at timestamptz NOT NULL,
  payment_id uuid, close_reason text,                -- e.g. RELEASED_BY_USER, HOLD_EXPIRED, PAYMENT_FAILED
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())
booking_seats(
  id uuid PK, booking_id uuid NOT NULL REFERENCES bookings ON DELETE CASCADE,
  show_id uuid NOT NULL, seat_code text NOT NULL CHECK (seat_code ~ '^[A-Z]{1,2}[0-9]{1,2}$'),
  tier text NOT NULL, price_paise int NOT NULL, active boolean NOT NULL DEFAULT true)
CREATE UNIQUE INDEX uq_active_seat ON booking_seats (show_id, seat_code) WHERE active;
CREATE UNIQUE INDEX uq_one_pending_per_user_show ON bookings (user_id, show_id) WHERE status = 'PENDING';
CREATE INDEX ON bookings (user_id, created_at DESC);
CREATE INDEX ON bookings (status, expires_at) WHERE status = 'PENDING';
CREATE INDEX ON booking_seats (booking_id);
idempotency_keys(
  user_id uuid NOT NULL, key uuid NOT NULL, request_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('IN_PROGRESS','COMPLETED')),
  response_code int, response_body jsonb,
  locked_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key))
outbox(id uuid PK, aggregate_id uuid NOT NULL, type text NOT NULL, payload jsonb NOT NULL,
       created_at timestamptz NOT NULL DEFAULT now(), published_at timestamptz)
CREATE INDEX ON outbox (created_at) WHERE published_at IS NULL;
processed_events(event_id uuid PK, processed_at timestamptz NOT NULL DEFAULT now())
```
A daily in-process cleanup deletes `idempotency_keys` older than 24 h (Redis-locked so one
replica runs it, same pattern as catalog).

### Show data from catalog
`GET {CATALOG_URL}/internal/shows/:id` through `@cinebook/http`'s `httpClient`, cached in
Redis for 60 s (`showinfo:{id}`), falling back to a direct call if Redis is down. Use it to
check: show exists and is `SCHEDULED`; now < `startsAt − BOOKING_CUTOFF_MIN`; every seat
exists in the layout and is not blocked; tier and **price snapshot** per seat.

### Idempotency middleware (`src/middleware/idempotency.ts`) — for `POST /bookings/hold`
`Idempotency-Key` header required (UUID) → missing or invalid = 400 `IDEMPOTENCY_KEY_REQUIRED`.
1. `request_hash` = SHA-256 of method + path + canonical JSON body (sorted keys).
2. In its **own short transaction**:
   `INSERT … (status 'IN_PROGRESS') ON CONFLICT (user_id, key) DO NOTHING RETURNING *`.
3. Inserted → run the handler. Afterwards: response < 500 → store `COMPLETED` +
   `response_code` + `response_body`; response ≥ 500 → **delete** the key so the client can retry.
4. Conflict → read the row:
   - different `request_hash` → 422 `IDEMPOTENCY_KEY_REUSED`
   - `COMPLETED` → replay the stored code and body with header `Idempotent-Replayed: true`
   - `IN_PROGRESS` and `locked_at` within 30 s → 409 `REQUEST_IN_PROGRESS` + `Retry-After: 1`
   - `IN_PROGRESS` and older than 30 s (the first request crashed) → take it over atomically
     (`UPDATE … SET locked_at = now() WHERE … AND locked_at < now() - interval '30 seconds' RETURNING`)
     and run the handler; if the takeover update returns no row → 409 `REQUEST_IN_PROGRESS`.

### Hold — `POST /bookings/hold` (user) — body `{ showId, seats: string[] }`
Implement exactly as spec section 6 "Hold algorithm":
1. Zod-validate; dedupe and **sort** seat codes; 1 ≤ count ≤ `MAX_SEATS_PER_BOOKING`.
2. Load show info (above). Errors: 404 `SHOW_NOT_FOUND`, 409 `BOOKING_CLOSED`,
   400 `INVALID_SEAT` (with the bad codes).
3. Generate `bookingId` (UUID v7).
4. **Redis fast path** (`src/locks/seat-locks.ts`, one Lua script, atomic): if any
   `seat:{showId}:{code}` exists → return the taken codes and set nothing; else set all keys
   to `bookingId` with `PX = HOLD_TTL_SEC * 1000`. Taken → 409 `SEAT_TAKEN`
   `{ details: { seats: [...] } }`. Wrap the call in `REDIS_LOCK_TIMEOUT_MS`; on Redis error or
   timeout, **continue without Redis** and increment the `redis_bypassed` metric.
5. **DB transaction** (`withTransaction`, READ COMMITTED, retries on 40P01/40001):
   a. **Lazy expiry:** `SELECT bs.id, b.id FROM booking_seats bs JOIN bookings b … WHERE bs.show_id = $1
      AND bs.seat_code = ANY($2) AND bs.active AND b.status = 'PENDING' AND b.expires_at < now()
      ORDER BY bs.seat_code FOR UPDATE OF bs, b`; mark those seats inactive and those bookings
      `EXPIRED` (`close_reason = 'HOLD_EXPIRED'`) with outbox `booking.expired`.
   b. Insert the booking (`PENDING`, `expires_at = now() + HOLD_TTL_SEC`, total = sum of snapshots).
   c. Insert `booking_seats` in seat-code order.
   d. Insert outbox `booking.held` `{ bookingId, showId, userId, seats, expiresAt }`.
6. On `23505` from `uq_active_seat` → release this booking's Redis keys (compare-and-delete)
   → find which seats are actively taken → 409 `SEAT_TAKEN` with those codes.
   On `23505` from `uq_one_pending_per_user_show` → release Redis keys → 409
   `ACTIVE_HOLD_EXISTS` with `{ details: { bookingId } }` of the existing hold.
   Any other error → release Redis keys and rethrow.
7. 201 → `{ booking: BookingDto, serverNow }` where
   `BookingDto = { id, showId, status, seats: [{ code, tier, pricePaise }], totalPaise, expiresAt, showStartsAt, createdAt }`.

Metrics: increment Redis counters (shared by all replicas): `metrics:booking:holds_ok`,
`holds_conflict`, `redis_conflicts`, `db_conflicts`, `redis_bypassed`, `idem_replays`, and a
per-minute bucket `metrics:booking:conflicts:<epochMinute>` (TTL 2 h) for the admin chart in
Phase 9. Metrics failures must never fail a request.

### Release — `DELETE /bookings/:id/hold` (owner)
Transaction: `SELECT … FOR UPDATE`; not found **or not the owner → 404** (do not reveal that
other users' bookings exist); status ≠ PENDING → 409 `INVALID_STATE`; else status `CANCELLED`,
`close_reason = 'RELEASED_BY_USER'`, seats inactive, outbox `booking.released`. After commit,
compare-and-delete the Redis keys. 204.

### Transitions (`src/services/transitions.ts`) — used by Phases 7 and 8
Each one is its own short transaction with `SELECT … FOR UPDATE` on the booking and returns a
typed outcome; none of them do HTTP calls inside the transaction:
- `confirm(bookingId, paymentId)`: PENDING and `expires_at > now()` → CONFIRMED (seats stay
  active), outbox `booking.confirmed` → `{ outcome: 'CONFIRMED' }`. Already CONFIRMED with the
  same payment → `{ outcome: 'ALREADY_CONFIRMED' }` (idempotent). PENDING but expired, or EXPIRED,
  FAILED or CANCELLED → `{ outcome: 'LATE', status }` (Phase 7 will refund).
- `fail(bookingId, reason)`: PENDING → FAILED, seats inactive, outbox `booking.failed`.
- `expire(bookingId)`: PENDING and expired → EXPIRED, seats inactive, outbox `booking.expired`.
- `cancelConfirmed(bookingId, userId)`: CONFIRMED and `now() < show_starts_at − CANCEL_WINDOW_MIN`
  → CANCELLED, seats inactive, outbox `booking.cancelled` (payment refunds it in Phase 7);
  otherwise 409 `CANCEL_WINDOW_CLOSED` or `INVALID_STATE`.
After a commit that deactivates seats, release their Redis keys (best effort).
Internal endpoints for testing and for Phase 6 (internal token only):
`POST /internal/bookings/:id/confirm` `{ paymentId }`, `/fail`, `/expire`.

### Read APIs
- `GET /shows/:id/seats` (optional identity): `{ showId, booked: string[], held: string[], mine: string[], serverNow }`,
  computed from **Postgres** (active seats; CONFIRMED → booked; PENDING with `expires_at > now()` →
  held, or `mine` when it's the caller's; expired PENDING counts as free).
- `GET /availability?showIds=a,b,c` (public, max 50 ids): per show
  `{ status: 'AVAILABLE' | 'FILLING_FAST' | 'SOLD_OUT', seatsLeft }` where capacity comes from
  catalog show info; FILLING_FAST at ≥ 70 % taken; cached in Redis for 5 s.
- `GET /bookings/:id` (owner or ADMIN; others → 404).
- `GET /me/bookings?status=upcoming|past|cancelled&cursor=` (keyset on `created_at DESC, id`),
  including movie title, theater name and show time from catalog show info (batched and cached).
- `POST /bookings/:id/cancel` (owner) → `cancelConfirmed`.

### Contracts — `packages/contracts/src/booking.ts`
`HoldRequest`, `BookingDto`, `HoldResponse`, `SeatMap`, `Availability`, `MyBookingsQuery`,
`MyBookingItem`, `BookingStatus`, error codes enum, and the outbox event payload schemas for
`booking.held|confirmed|failed|expired|released|cancelled` (`{ eventId, type, occurredAt,
aggregateId, version: 1, payload }`). Unit tests.

### Gateway route file — `services/gateway/src/routes.d/booking.routes.ts`
`target: 'SERVICE_BOOKING_URL'`, `targetDefault: 'http://localhost:4003'`, rewrite `/api` → ``:
- `GET /api/shows/:id/seats` → `optional`
- `GET /api/availability` → `public`
- `POST /api/bookings/hold` → `user`, rate limit 20/min per user
- `DELETE /api/bookings/:id/hold`, `GET /api/bookings/:id`, `POST /api/bookings/:id/cancel`,
  `GET /api/me/bookings` → `user`
Check that `/api/shows/:id/seats` does not collide with catalog's exact `/api/shows/:id`.

### Compose — `infra/compose/40-booking.yml`
Three explicit services `booking-1`, `booking-2`, `booking-3` (use a YAML anchor so they share
config) under `profiles: ["app"]`, each with its own `INSTANCE_ID`, healthcheck, and
`depends_on` postgres, redis and catalog-service healthy. Add a `gateway:` entry setting
`SERVICE_BOOKING_URL: http://booking-1:4003,http://booking-2:4003,http://booking-3:4003`
and depending on the three. Migrations must be safe when 3 replicas start at once
(use a Postgres advisory lock around `runMigrations` inside booking-service, not a change to `@cinebook/db`).

---

## Part B — Tests (Testcontainers Postgres + Redis; catalog replaced by a small fake HTTP server serving `/internal/shows/:id`)
Build a test harness that starts **3 booking app instances in-process** on random ports sharing
the same Postgres and Redis, and spreads requests across them.
1. Hold happy path: 201, price snapshot and totals correct, outbox `booking.held` row exists.
2. **1,000 concurrent holds on one seat**, 1,000 different users, spread over the 3 instances →
   exactly **1** × 201, **999** × 409 `SEAT_TAKEN`, exactly 1 active `booking_seats` row. Report the duration.
3. Same as 2 **with Redis stopped** → still exactly 1 winner (the DB index decides); `redis_bypassed` > 0.
4. **Deadlock test:** 50 concurrent pairs, one asking `[A1,A2]` and the other `[A2,A1]` → no 500s,
   exactly one winner per pair.
5. **Overlapping sets fuzz:** 300 concurrent requests for random 2–4-seat sets in one 20-seat row →
   SQL check: no seat active twice; every winning booking's seats are disjoint.
6. **Idempotency:** the same key sent 10× **sequentially** → 1 booking, 9 replays with
   `Idempotent-Replayed: true` and identical bodies; 10× **concurrently** → 1 booking, the rest are
   replays or 409 `REQUEST_IN_PROGRESS` (never a second booking); same key + different body → 422.
7. **Crash takeover:** a stale `IN_PROGRESS` row (`locked_at` 60 s ago) → the request proceeds and completes.
8. **5xx is retryable:** force a DB failure inside the handler → 500, key deleted; retry with the same key → 201.
9. **Lazy expiry:** `HOLD_TTL_SEC=2`; user A holds F7; wait 2.5 s; user B holds F7 → 201; A's booking is
   EXPIRED with `close_reason = HOLD_EXPIRED` and an outbox `booking.expired` row.
10. **Release:** owner → 204, seat map shows the seat free at once, Redis keys gone; another user → 404.
11. One pending hold per user per show → 409 `ACTIVE_HOLD_EXISTS` with the existing booking id.
12. Validation: unknown seat, blocked seat, 7 seats, show starting in 5 min (`BOOKING_CLOSED`),
    cancelled show (`SHOW_NOT_FOUND` or `BOOKING_CLOSED` — document which), missing Idempotency-Key.
13. **Confirm vs. expire race:** 100 iterations, each with a booking whose expiry is right now, running
    `confirm` and `expire` concurrently → every booking ends in exactly one terminal state, with exactly
    one matching outbox event (`booking.confirmed` xor `booking.expired`), and seats active iff CONFIRMED.
14. Confirm idempotency: confirm twice with the same payment → `CONFIRMED` then `ALREADY_CONFIRMED`; confirm
    after expiry → `LATE`.
15. Cancel: > 2 h before show → CANCELLED + `booking.cancelled`; inside the window → 409 `CANCEL_WINDOW_CLOSED`.
16. Seat map: booked, held, mine and expired-as-free all correct.
17. Availability thresholds (0 %, 69 %, 70 %, 100 %).
18. Atomicity: force a failure after the booking insert but before commit → no booking, no seats,
    no outbox row, Redis keys released.
19. `/me/bookings` keyset pagination returns each booking once, newest first.

---

## Part C — ADRs
- `0006-seat-locking-redis-plus-db-constraint.md`: why two layers (Redis absorbs the stampede cheaply;
  the partial unique index makes double booking impossible even if Redis fails or lies); why the lock value
  is the booking id; why Redis TTL = hold TTL; lazy expiry vs. waiting for a worker; include the numbers
  from tests 2 and 3.
- `0007-read-committed-with-row-locks.md`: READ COMMITTED + unique index + `FOR UPDATE` vs. SERIALIZABLE
  (throughput and retry storms); lock ordering to avoid deadlocks; `lock_timeout`.
- `0008-idempotency-keys.md`: DB-backed keys, the 4 conflict cases, crash takeover, why 5xx deletes the key,
  and why the key insert is outside the business transaction.

---

## Acceptance criteria (run every one; paste results in the report)
1. Part 0: catalog and gateway tests pass (including the new round-robin test); a fresh
   `generate:shows` produces only 5-minute start times (paste 10 sample times from one theater).
2. `pnpm format:check`, `pnpm check`, `pnpm test:integration` pass for the whole repo.
3. Paste the output of tests 2, 3, 4, 5, 6 and 13 with counts and durations.
4. `COMPOSE_PROFILES=app ./scripts/dev.sh reset` (fresh DBs) then
   `COMPOSE_PROFILES=app ./scripts/dev.sh up --build && ./scripts/wait-for-healthy.sh` → all containers
   healthy, including booking-1/2/3.
5. Through the gateway with curl: log in as the demo user, pick a show (`/api/movies/:id/shows`), hold 2 seats
   with an Idempotency-Key → 201; repeat the same request → replayed; `GET /api/shows/:id/seats` shows them
   in `mine`; a second user holding one of them → 409 `SEAT_TAKEN`; release → 204; seat map shows them free.
6. Round robin: 9 calls to `/api/availability?showIds=…` show `x-served-by` cycling over booking-1/2/3.
7. A script `services/booking-service/scripts/race.ts` (`pnpm --filter @cinebook/booking-service race --n 1000 --show <id> --seat E7`)
   that creates N users through auth (or uses a seeded pool), then fires N concurrent holds through the
   **gateway** and prints successes, conflicts, other errors and p50/p95/p99 latency. Run it against the
   Compose stack with N = 1000 and paste the output. (Raise the gateway's per-user hold rate limit only via
   env for this run if needed, and say so.) Expected: exactly 1 success.
8. Stop `booking-2` (`docker stop`) and repeat check 6 → traffic continues on 1 and 3.
9. `./scripts/dev.sh down`; `git status --porcelain` shows only owned or granted files.

## Report
Write `reports/phase-05-report.md` using the spec's section 12 template.
