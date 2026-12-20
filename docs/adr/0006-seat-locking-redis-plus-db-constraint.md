# ADR 0006 — Two-Layer Seat Locking (Redis Lua Fast Path + Postgres Partial Unique Index)

## Status

Accepted

## Context

At peak demand, 1,000 users can click the same cinema seat simultaneously across 3 stateless `booking-service` replicas. Exactly one request must win, none may double-book, and correctness must survive a Redis outage or crash mid-request.

## Decision

We use two complementary layers:

1. **Redis Lua fast path (`seat:{showId}:{code}`)**
   - Before starting a DB hold transaction, a single atomic Lua script checks whether any requested seat key exists. If any exist, it returns the taken codes and sets nothing; otherwise it sets every key to the pre-generated **`bookingId` (UUID v7)** with **`PX = HOLD_TTL_SEC * 1000`**.
   - Setting the value to `bookingId` enables **compare-and-delete** on release so a delayed cleanup from a losing/expired attempt can never delete another booking's lock.
   - Setting Redis TTL equal to the DB hold TTL ensures Redis never outlives the source of truth even if a replica crashes before releasing.
   - All Redis lock calls are wrapped in a `REDIS_LOCK_TIMEOUT_MS` (200 ms) timeout; on error or timeout, the service logs a warning, increments `redis_bypassed`, and proceeds directly to Postgres.

2. **PostgreSQL final guard (`uq_active_seat`)**
   - `CREATE UNIQUE INDEX uq_active_seat ON booking_seats (show_id, seat_code) WHERE active;`
   - **Lazy expiry** runs inside the hold transaction before inserting: any active `PENDING` seat on the requested codes with `expires_at < now()` is locked in sorted seat-code order (`FOR UPDATE OF bs, b`), marked inactive, transitioned to `EXPIRED`, and recorded in `outbox` as `booking.expired`. This keeps correctness independent of background worker lag.
   - A `23505` violation on `uq_active_seat` rolls back the transaction, compare-and-deletes this booking's Redis keys, queries the currently active seat codes, and responds `409 SEAT_TAKEN`.

## Measured Proof (Testcontainers, 3 in-process booking replicas)

| Scenario                               | Winners (201) | Conflicts (409) | Errors | Duration | `redis_conflicts` | `db_conflicts` | `redis_bypassed` |
| -------------------------------------- | ------------: | --------------: | -----: | -------: | ----------------: | -------------: | ---------------: |
| Test 2: 1,000 holds, Redis **UP**      |             1 |             999 |      0 | 2,947 ms |               999 |              0 |                0 |
| Test 3: 1,000 holds, Redis **STOPPED** |             1 |             999 |      0 | 3,754 ms |                 0 |            999 |            1,000 |

## Consequences

- **Pros:** Under normal operation, 999/999 losing requests are absorbed by Redis Lua without touching Postgres hold writes (`db_conflicts = 0`). During a total Redis outage, zero double bookings occur (`wins = 1`, `409 = 999`, `other = 0`).
- **Cons:** When Redis is bypassed, Postgres absorbs the write-conflict load (+27% total race duration in our local Testcontainers run), which is an intentional correctness-first trade-off.

## Phase 06 Update — Non-Authoritative Redis Pre-Check

Before claiming a row in `idempotency_keys`, `booking-service` now runs a read-only Lua `EXISTS` pre-check (`cbCheckSeatLocks`) across the requested `seat:{showId}:{code}` keys (same 200 ms timeout and fail-open behavior). If any requested seat is already locked in Redis, the service responds `409 SEAT_TAKEN` immediately **without** opening a hold transaction or inserting an `idempotency_keys` row.

### Why this remains correct

- The pre-check is purely read-only and has no side effects, so re-running a rejected request is safe.
- Idempotency only needs to guard requests that mutate state; those still execute the full idempotency claim → atomic Redis Lua acquire → Postgres `uq_active_seat` transaction.
- A previously completed `Idempotency-Key` is still checked via a Postgres point lookup **before** the pre-check, so legitimate replays continue to return the original response even after someone else locks the seats.
- A key rejected by the pre-check leaves no `idempotency_keys` row, so retrying the same key after the seat is released is allowed to succeed with `201`.

### Updated In-Process Measured Proof (Phase 05 vs. Phase 06)

| Scenario                               | Phase 05 Duration | Phase 06 Duration | Phase 06 p50 | Phase 06 p95 | Phase 06 p99 | `redis_conflicts` | `db_conflicts` | `redis_bypassed` |
| -------------------------------------- | ----------------: | ----------------: | -----------: | -----------: | -----------: | ----------------: | -------------: | ---------------: |
| Test 2: 1,000 holds, Redis **UP**      |          2,947 ms |          2,682 ms |   2,373.9 ms |   2,565.0 ms |   2,573.8 ms |               999 |              0 |                0 |
| Test 3: 1,000 holds, Redis **STOPPED** |          3,754 ms |          3,223 ms |   2,138.5 ms |   3,145.9 ms |   3,150.3 ms |                 0 |            999 |            2,000 |

Note: `redis_bypassed` is `2,000` in Test 3 because both the pre-check and the atomic acquire attempt Redis and fail open independently. Under a simultaneous burst starting from an empty lock state, all arriving requests still perform one read-only point lookup for an existing completed key before the pre-check (and those arriving before the winner commits the Redis lock proceed to the atomic acquire).
