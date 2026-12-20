# ADR 0009 — Transactional Outbox and Redis Streams

## Status

Accepted

## Context

When `booking-service` or `payment-service` updates its PostgreSQL database and also needs to notify other services (`payment-service`, `booking-service`, `notification-service`), doing a direct DB write followed by a broker publish creates the **dual-write problem**: a crash or network blip between the two leaves state permanently inconsistent.

We also need consumer groups, retries, stuck-message recovery, and dead-letter handling without adding RabbitMQ or Kafka to our locked stack.

## Decision

1. **Transactional outbox (`outbox` table per service)**
   - Every domain event is written to `outbox` **inside the same PostgreSQL transaction** as the business row update.
   - `@cinebook/events` runs `createOutboxRelay`, which claims unpublished rows using `SELECT ... WHERE published_at IS NULL ORDER BY created_at, id LIMIT $1 FOR UPDATE SKIP LOCKED`, publishes them via pipelined `XADD <stream> MAXLEN ~ 100000 * event <json>`, and sets `published_at = now()` before committing.
   - Because `SKIP LOCKED` skips rows locked by sibling replicas, multiple `booking-service` replicas safely relay in parallel without double-publishing in normal operation.

2. **Why Redis Streams instead of RabbitMQ/Kafka**
   - Redis 7.4 is already required for seat locks, caching, rate limits, and Socket.IO adapter.
   - Redis Streams provide `XGROUP`, `XREADGROUP`, pending entries lists (PEL), `XAUTOCLAIM` for rescuing crashed consumers, and exact delivery counts (`XPENDING`), avoiding another stateful broker to deploy and monitor.

3. **At-least-once delivery + inbox table = effectively once**
   - If a relay crashes after `XADD` and before `COMMIT`, the event is republished. Every consumer executes its handler inside a DB transaction that starts with `INSERT INTO processed_events(event_id) VALUES ($1) ON CONFLICT DO NOTHING`. Zero inserted rows skips the handler and `XACK`s immediately.

4. **Ordering limits & DLQ**
   - Streams do not guarantee global ordering across aggregates or retries, so every handler and state transition is order-tolerant and guarded by conditional SQL (`WHERE status = 'PENDING'`, `WHERE status = 'PROCESSING'`, `WHERE status = 'REFUND_PENDING'`).
   - Messages failing `maxDeliveries` (5) times are written to `stream:dlq` with stream, group, message id, error, and raw payload, then `XACK`ed so poison pills cannot block a consumer group.

## Consequences

- **Pros:** Zero dual-write inconsistency, one less piece of infrastructure, crash-resilient multi-replica relay and consumption.
- **Cons:** Consumers must always be idempotent and order-tolerant; Redis stream retention (`MAXLEN ~ 100000`) is bounded rather than an infinite log.
