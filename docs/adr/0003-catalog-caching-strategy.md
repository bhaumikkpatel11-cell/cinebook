# ADR 0003: Catalog Caching Strategy

- **Status:** Accepted
- **Date:** 2026-12-20

## Context

Catalog endpoints (`GET /cities`, `GET /movies`, `GET /movies/:id`, `GET /movies/:id/shows`, `GET /shows/:id`) receive the vast majority of read traffic in CineBook while mutating infrequently (daily TMDB syncs, show generation, and occasional admin edits). Heavy spikes (for example when a popular movie opens for booking) must not stampede PostgreSQL, and Redis outages must never take browsing offline.

## Decision

1. **Cache-aside in Redis:** Public GET handlers read from Redis first (`cache:v1:<ns>:<nsVersion>:<sha1(normalizedQuery)>`) with TTL `CACHE_TTL_SEC ± 10%` jitter so keys do not expire simultaneously.
2. **Namespace versioning instead of key deletion:** Each namespace (`cities`, `movies`, `shows`, `theaters`) keeps an integer counter `cache:ns:<ns>`. Any admin write or sync simply executes `INCR cache:ns:<ns>`, immediately routing reads to fresh keys while letting old keys expire naturally. We never run `KEYS` or `SCAN` deletes.
3. **Single-flight stampede protection:** On a cache miss, a caller tries `SET lock:<key> NX PX 3000`. The winner queries Postgres and writes the cache; concurrent callers poll the cache every 50 ms for up to 1 s before falling back to Postgres.
4. **Fail open to PostgreSQL:** If Redis errors or times out, catalog-service logs a warning and serves straight from Postgres with `X-Cache: MISS`.
5. **HTTP ETags + `Cache-Control`:** Responses carry a weak SHA-1 `ETag` and `Cache-Control: public, max-age=60, stale-while-revalidate=300`. Clients sending a matching `If-None-Match` receive `304 Not Modified`.

## Alternatives considered

- **Write-through caching:** Rejected because computing every filtered/paginated `/movies` query variant on each write is infeasible.
- **Pattern deletion (`SCAN` + `DEL`):** Rejected because it is slow, non-atomic, and fragile under high key counts.
- **No Redis cache (HTTP CDN only):** Rejected because internal traffic, cache warming, and dynamic query combinations still benefit from shared origin caching across replicas.

## Consequences

- O(1) invalidation with zero risk of blocking Redis on `KEYS`/`SCAN`.
- Cold-key spikes hit Postgres once instead of 50+ times.
- Slightly stale keys occupy Redis memory until their TTL expires (~5 min), which is negligible for catalog payloads.
- Redis remains purely an optimization; Postgres stays the single source of truth.
