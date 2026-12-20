# ADR 0008 — Database-Backed Idempotency Keys

## Status

Accepted

## Context

Clients retrying `POST /api/bookings/hold` after network drops, gateway timeouts, or double clicks must never create duplicate holds or lose track of an already-committed booking.

## Decision

We implement a Postgres-backed `idempotency_keys` table keyed by `(user_id, key)`:

- `key` is a client-supplied UUID in the `Idempotency-Key` header (missing/invalid → `400 IDEMPOTENCY_KEY_REQUIRED`).
- `request_hash` is the SHA-256 of `method`, `path`, and canonicalized JSON body (sorted keys).
- The claim (`INSERT ... ON CONFLICT DO NOTHING`) executes in **its own short transaction before** the business transaction so concurrent duplicate requests observe the lock immediately and do not pile up behind the hold transaction.

### The 4 conflict cases

1. **Different `request_hash`** → `422 IDEMPOTENCY_KEY_REUSED`.
2. **Status `COMPLETED`** → replay exact stored `response_code` and `response_body` with header `Idempotent-Replayed: true`.
3. **Status `IN_PROGRESS` with `locked_at` within 30 s** → `409 REQUEST_IN_PROGRESS` with `Retry-After: 1`.
4. **Status `IN_PROGRESS` older than 30 s (crash takeover)** → atomically reclaim via `UPDATE ... SET locked_at = now() WHERE locked_at < now() - interval '30 seconds' RETURNING` and execute the handler.

### Finalization and 5xx behavior

- Middleware intercepts `res.json` and commits the outcome **before** flushing the response to the client so an immediate retry always hits `COMPLETED`.
- Responses `< 500` (including deterministic `409` conflicts) are stored as `COMPLETED`.
- Responses `>= 500` **delete** the idempotency row so transient failures remain safely retryable with the same key.
- A daily Redis-locked cleanup job deletes rows older than 24 hours.

## Consequences

- **Pros:** Survives replica restarts and process crashes; works uniformly across all 3 stateless booking replicas without sticky sessions; strictly distinguishes retries from key reuse.
- **Cons:** Adds one tiny claim transaction and one update/delete per hold request — negligible compared to double-booking risk.
