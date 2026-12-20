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
