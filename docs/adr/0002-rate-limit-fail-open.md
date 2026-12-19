# ADR 0002: Gateway Rate Limiting Fails Open When Redis Is Unavailable

- **Status:** Accepted
- **Date:** 2026-12-20

## Context

The API gateway enforces per-IP and per-user sliding-window rate limits using Redis sorted sets and an atomic Lua script. Redis is a shared dependency that can experience transient restarts, network blips, or outages. We need to decide how the gateway behaves when a rate-limit check fails because Redis is unreachable.

## Decision

Gateway rate limiting **fails open**: if the Redis Lua script throws an error or times out, the gateway logs a warning (`requestId`, `route`, `err`) and allows the request to proceed to the upstream service.

## Alternatives considered

- **Fail closed (return 429 or 503 on Redis error):** Rejected as the global default because a Redis hiccup would cause a total site outage for legitimate users browsing movies, signing in, or viewing tickets—violating our rule that Redis is an optimization rather than a single point of failure for availability.
- **In-memory fallback limiter:** Deferred for now; each gateway replica has independent memory and adds complexity without coordinating limits across replicas.

## Consequences

- **Availability over strict abuse protection:** Legitimate traffic continues flowing during a Redis outage, and core correctness (like seat locking via Postgres partial unique index) remains intact.
- **Temporary exposure:** During a Redis outage, brute-force or scraping traffic could briefly exceed configured limits until Redis recovers. Alerts should monitor the rate-limit fail-open warning metric.
- **When to fail closed instead:** High-risk financial or irreversible endpoints (for example, real payment capture, card-testing endpoints, OTP/SMS sending that incurs per-message cost, or admin destructive operations) should choose **fail-closed** (`503 SERVICE_UNAVAILABLE`) so a Redis outage cannot enable fraud or runaway billing.
