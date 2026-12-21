# CineBook — Interview Notes

Concise answers grounded in this repository for common backend, distributed systems, and frontend engineering questions.

## Concurrency & Locking

**1. Why not just use a database lock instead of Redis?**

- In a 1,000-user stampede on one seat, hitting Postgres for all 1,000 requests exhausts connection pools, increases row/index contention, and slows p95 latency dramatically (measured on `/demo`: **2.4 s p95 with Redis vs 6.8 s p95 with Postgres alone**).
- Redis Lua script (`services/booking-service/src/locks/seat-locks.ts`) checks and claims all seats in one atomic round-trip and rejects 999 losers in `<1 ms` without touching Postgres write transactions.

**2. What if Redis and Postgres disagree, or Redis dies?**

- Postgres is always the source of truth; Redis is strictly an optimization (ADR 0006).
- On Redis failure/timeout, `seatLocks` returns `{ status: 'bypassed' }` and Postgres enforces correctness via partial unique index `uq_active_seat ON booking_seats(show_id, seat_code) WHERE active`.
- On DB unique violation (`23505`), the booking service releases its Redis lock keys using a Lua check-and-delete script (verifying value === `bookingId`) so a slow loser never deletes another booking's lock.

**3. Why `READ COMMITTED` instead of `SERIALIZABLE`?**

- `SERIALIZABLE` throws frequent `40001` serialization failures under concurrent contention, forcing expensive whole-transaction retries (ADR 0007).
- Combining `READ COMMITTED` with sorted `FOR UPDATE` locks and the partial unique index keeps transactions short and deterministic with near-zero retry storms.

**4. How do you prevent deadlocks on multi-seat bookings?**

- Every hold normalizes and sorts seat codes lexicographically ascending (`['A1', 'A2']` == `['A2', 'A1']`) before locking in both Redis and Postgres.
- `withTransaction` (`packages/db/src/index.ts`) still retries SQLSTATE `40P01`/`40001` with exponential backoff and jitter as a safety net.

**5. Why lazy expiry AND background expiry workers?**

- If a hold expired 1 second ago and a new buyer requests that seat before the worker's next 5 s tick, lazy expiry inside the hold transaction expires the stale `PENDING` row first (in sorted seat-code order).
- Meanwhile, 2 `booking-worker` instances (`services/booking-service/src/workers/expiry.ts`) sweep expired holds in parallel using `FOR UPDATE SKIP LOCKED` so seat maps, metrics, and realtime clients stay fresh even when no one clicks that seat.

## Payments, Idempotency & Sagas

**6. How do you prevent double charges on client retries?**

- Every `POST /api/bookings/hold` and `POST /api/payments` requires an `Idempotency-Key` UUID header (ADR 0008).
- `idempotency_keys` (`PRIMARY KEY (user_id, key)`) stores `request_hash`, `status` (`IN_PROGRESS`/`COMPLETED`), and the cached response. Reusing the same key with a different payload returns `422 IDEMPOTENCY_KEY_REUSED`.
- On top of that, `payments` has partial unique index `uq_one_live_payment_per_booking ON payments (booking_id) WHERE status <> 'FAILED'`.

**7. What happens if the server crashes after charging the user, before confirming the booking?**

- `payment-service` records the webhook outcome and writes an outbox row atomically in Postgres. On restart, the outbox relay publishes `payment.succeeded` to Redis Streams.
- If the webhook itself was lost completely, `payment-worker`'s reconciliation job (`services/payment-service/src/workers/reconcile.ts`) queries the provider (`GET /v1/intents?reference=`), discovers the succeeded charge, and replays it via `src/webhooks/apply.ts`.

**8. What if a slow payment succeeds _after_ the 5-minute seat hold expired?**

- `booking-service` uses conditional SQL transitions (`WHERE status = 'PENDING'`). An `EXPIRED` booking never flips back to `CONFIRMED`.
- Instead, `booking-service` emits `booking.late_payment`, which `payment-service` consumes to trigger an automatic compensating refund (ADR 0010).

**9. How does webhook security and deduplication work?**

- Webhooks carry HMAC-SHA256 signature `t=<unix>,v1=<hex>` verified via `timingSafeEqual` with a replay timestamp window (ADR 0011).
- `webhook_events` stores `provider_event_id` as primary key, so receiving the same webhook 5 times (`dupe` scenario) processes it once and ignores the other 4.

## Events & Messaging

**10. How does the transactional outbox guarantee no lost events?**

- Every state change inserts its event into the service's `outbox` table inside the **same DB transaction** as the business mutation (ADR 0009).
- Background relays poll unpublished rows using `FOR UPDATE SKIP LOCKED`, publish to Redis Streams, and mark `published_at`.

**11. Why Redis Streams instead of Kafka?**

- At portfolio and single-cluster scale, Redis is already in the stack for locks, cache, rate limiting, and Socket.IO pub/sub. Redis Streams provides consumer groups, `XREADGROUP`, `XACK`, and `XAUTOCLAIM` with minimal operational overhead.
- At 100× throughput with multi-team replay and long retention requirements, migrating the `@cinebook/events` abstraction to Kafka/Redpanda would be the natural next step.

**12. How do you guarantee at-most-once side effects like emails?**

- Consumers run the event handler and `INSERT INTO processed_events (event_id)` in a transaction (with `notifications.event_id UNIQUE` as a second guard). Redelivered events conflict on `event_id` and are acked cleanly without resending.

## Security, Auth & Realtime

**13. Why asymmetric ES256 JWTs + JWKS instead of a shared secret?**

- Only `auth-service` holds the private signing key; `gateway` and `realtime-service` verify tokens with the public JWKS endpoint (ADR 0001).
- Services behind the gateway trust `x-user-id`/`x-user-role` only when `x-internal-token` matches using constant-time comparison.

**14. Where are tokens stored on the frontend?**

- The 15-minute access token lives strictly in JS memory (Zustand store, never `localStorage`), while the 7-day rotating refresh token lives in an `httpOnly` cookie (ADR 0005). Concurrent `401` responses share a single-flight refresh promise.

**15. Why WebSocket-only transport for Socket.IO?**

- HTTP long-polling requires sticky sessions across `realtime-1` and `realtime-2`. Forcing `transports: ['websocket']` lets the gateway round-robin connections while `@socket.io/redis-adapter` broadcasts room events across both instances (ADR 0012).

## Frontend & Performance

**16. Why did `/demo` and `/admin` Lighthouse Performance jump from ~64–68 to 100?**

- Rendering 1,000 DOM spans for `RaceGrid` and 384 spans for the conflict chart caused ~860–960 ms of Total Blocking Time and >1,000 DOM nodes.
- Rewriting both onto DPR-aware `<canvas>` elements (with a single overlaid jelly dot for the winner and `MutationObserver` theme redraws) dropped TBT to **0 ms**, cut DOM size by 78–90%, and raised both routes to **100 Performance / 100 Accessibility**.

**17. How do you avoid unnecessary re-renders on the seat map?**

- Each `SeatCell` is memoized so toggling one seat re-renders only that seat (verified in `SeatMap.test.tsx`).

## Scaling & Verification

**18. How would you scale CineBook to 100× traffic?**

- Move Postgres to a managed HA cluster with read replicas (routing catalog/availability reads off primary), partition `bookings`/`booking_seats`/`outbox` by `show_starts_at` or `show_id`, shard hot regions/cities, move event bus to Kafka if retention/fan-out outgrows Redis Streams, and add Prometheus + OpenTelemetry + Grafana alerting.

**19. How do you _prove_ the system is correct?**

- Real Testcontainers integration tests (no mocked DBs/Redis) across all services, k6 load tests (`browse`, `booking-flow`, 3× 1,000-user `hot-seat`, `soak`), 7 chaos experiments with an automated 8-rule cross-database invariant checker (`pnpm invariants`), and Playwright E2E + axe accessibility tests.
