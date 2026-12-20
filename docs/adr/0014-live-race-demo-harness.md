# ADR 0014 — Live Concurrency Demo Harness (`/demo`)

- **Status:** Accepted
- **Date:** 2026-12-20

## Context

CineBook's core claim is: _1,000 users click seat `E7` at the same instant — exactly ONE wins, zero double bookings, even with Redis turned off._ Visitors need a safe, public, one-click page (`/demo`) that runs this real race through the real booking stack without corrupting catalog listings, admin KPIs, or email/event streams.

## Decision

1. **Dedicated synthetic `DEMO_SHOW_ID` (`00000000-0000-4000-8000-00000000de30`):**
   `booking-service`'s `catalog/client.ts` answers `getShow(DEMO_SHOW_ID)` locally with a standard 12×18 layout (`SCHEDULED`, starts 30 days out). It never appears in catalog databases or public listings.

2. **Real HTTP path across all 3 replicas:**
   `POST /demo/race` acquires a cluster-wide lock (`SET lock:demo-race <runId> NX PX 120000` → else `409 DEMO_BUSY` with the running `runId`), resets prior demo bookings for seat `E7`, generates `N` synthetic UUIDs + `Idempotency-Key` headers, and fires `N` concurrent `POST /bookings/hold` requests round-robin across `DEMO_TARGET_URLS` (`booking-1`, `booking-2`, `booking-3`). Responses stream into a Redis list (`demo:run:<runId>:results`, TTL 1 h) polled every 250 ms via `?since=<index>`.

3. **Request-scoped `redis-off` mode (`x-cb-demo-redis-off: 1`):**
   When `mode: 'redis-off'` is chosen, the harness attaches `x-cb-demo-redis-off: 1` alongside the valid `x-internal-token`. Inside `booking-service`, an `AsyncLocalStorage` context skips the Redis pre-check, Lua `acquire`, and `release` **for that request only** — so Postgres's partial unique index `uq_active_seat(show_id, seat_code) WHERE active` alone enforces uniqueness. Without a matching `x-internal-token`, the header is completely ignored.

4. **Strict isolation from production metrics and streams:**
   For `showId === DEMO_SHOW_ID`, `demoRequestContext` suppresses admin KPI counters (`holds_ok`, `holds_conflict`, conflict buckets) and suppresses `outbox` inserts so demo runs never pollute the Admin dashboard or fire 1,000 events into Redis Streams. After every run, Postgres is queried directly to verify `activeRowsForSeat === 1`.

5. **Public abuse protection:**
   The gateway exposes `POST /api/demo/race` with a strict `3/min/IP` rate limit, and only one race executes cluster-wide at a time.

## Consequences

- Visitors see real distributed concurrency behavior across all 3 `booking-service` replicas — including `redis-off` proof that Postgres is the truth.
- Normal user traffic, Admin KPIs, and Redis Streams stay completely clean.
- Slight trade-off: demo runs do not generate conflict spikes on `/admin`'s conflict chart (by design; the chart reflects real booking traffic and load tests like `race.ts`).
