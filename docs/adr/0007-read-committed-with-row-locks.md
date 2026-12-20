# ADR 0007 — READ COMMITTED with Row Locks and Partial Unique Index

## Status

Accepted

## Context

Concurrent seat holds and booking state transitions (`confirm`, `fail`, `expire`, `cancel`) must remain strictly consistent across 3 stateless `booking-service` replicas sharing one PostgreSQL 17 database. Two isolation strategies were considered:

1. `SERIALIZABLE` transactions with automatic retry loops.
2. `READ COMMITTED` paired with explicit constraints (`uq_active_seat`, `uq_one_pending_per_user_show`), row-level `FOR UPDATE` locks, and sorted lock ordering.

## Decision

We use **`READ COMMITTED`** with:

- Partial unique index `uq_active_seat ON booking_seats (show_id, seat_code) WHERE active` to enforce seat exclusivity in the database engine itself.
- Partial unique index `uq_one_pending_per_user_show ON bookings (user_id, show_id) WHERE status = 'PENDING'`.
- `SELECT ... FOR UPDATE` inside short transactions for every state transition (`confirm`, `fail`, `expire`, `cancelConfirmed`, `release`) and lazy expiry (`FOR UPDATE OF bs, b`).
- Deterministic ascending seat-code sorting (`normalizeAndSortSeats` and `ORDER BY seat_code ASC`) before acquiring any Redis or Postgres lock so opposite-order requests (`[A1, A2]` vs `[A2, A1]`) cannot deadlock.
- Bounded database timeouts (`statement_timeout = 5000 ms`, `lock_timeout = 3000 ms`, `idle_in_transaction_session_timeout = 10000 ms`) inherited from `@cinebook/db`.
- Automatic retry (exponential backoff + jitter, max 3) on SQLSTATE `40P01` (deadlock) and `40001` (serialization failure).

## Consequences

- **Pros:** High throughput under heavy contention; rejected holds fail immediately with `23505` instead of triggering `40001` serialization retry storms; lock ordering eliminates circular waits; `lock_timeout` caps worst-case tail latency.
- **Cons:** Invariants must be encoded carefully in constraints and conditional `UPDATE ... WHERE status = 'PENDING'` statements, which are thoroughly covered by the integration suite (including 1,000-way races, 50 opposite-order pairs, and 100 `confirm` vs `expire` races).
