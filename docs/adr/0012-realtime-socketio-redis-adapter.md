# ADR 0012 — Realtime Seat Updates via Socket.IO + Redis Adapter

- **Status:** Accepted
- **Date:** 2026-12-20

## Context

Users viewing the same show need to see seats held, released, or booked by others within roughly a second, plus an accurate count of viewers on that show. We run two `realtime-service` instances behind a round-robin gateway (`SERVICE_REALTIME_URL`) with no sticky sessions.

## Decision

1. **One consumer group (`realtime`) on `stream:booking` + `@socket.io/redis-adapter` broadcast:**
   Both instances share the same Redis Streams consumer group in **inbox-less mode** (no Postgres `processed_events` table, since re-emitting a seat update is harmless and idempotent in the UI). Whichever instance consumes an event broadcasts it to `show:{showId}` through the Redis adapter (two dedicated `ioredis` pub/sub clients), so clients on _every_ instance receive every event without duplicating stream consumption work.

2. **WebSocket-only transport (`transports: ['websocket']`):**
   HTTP long-polling requires sticky sessions so polling requests hit the same server memory holding the Socket.IO session ID. Locking both server and client to WebSocket upgrades lets the gateway load-balance connections round-robin across `realtime-1` and `realtime-2` with zero session affinity.

3. **Zero user or booking identifiers on broadcasts:**
   `seat.locked`, `seat.released`, and `seat.booked` carry strictly `{ showId, seats, at }`. `userId` and `bookingId` are stripped before emit because rooms are public (anonymous viewers may join). Viewer counts use `io.in(room).fetchSockets()` across the adapter, throttled to at most once per second per room.

4. **Refetch-on-reconnect & graceful polling fallback:**
   WebSocket delivery is best-effort (at-most-once while disconnected). On reconnect, the client immediately invalidates `/api/shows/:id/seats` to heal any missed events. While connected, background polling slows from 5 s to a 30 s safety refetch; while disconnected or if all realtime instances are down, the badge switches to `"Reconnecting…"` and polling automatically drops back to 5 s.

5. **Booking correctness never depends on realtime:**
   Postgres remains the source of truth with its partial unique index `uq_active_seat`. A delayed or dropped Socket.IO frame can only cause an optimistic UI click that receives a safe `409 SEAT_TAKEN` response and immediate seat refresh.

## Consequences

- Horizontal scaling of `realtime-service` only requires adding replicas behind the gateway and pointing them at the same Redis cluster.
- Clients get sub-second live updates without polling load, while staying fully functional during realtime restarts or outages.
- Slight trade-off: corporate proxies that block WebSocket upgrades fall back to 5 s HTTP polling instead of Socket.IO long-polling.
