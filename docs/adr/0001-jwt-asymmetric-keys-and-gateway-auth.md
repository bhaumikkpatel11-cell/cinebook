# ADR 0001: Asymmetric JWT Keys (ES256 + JWKS) and Gateway Authentication

- **Status:** Accepted
- **Date:** 2026-12-20

## Context

CineBook runs multiple internal microservices behind a single public API gateway. Every authenticated request needs a verified user identity (`userId`, `role`) without forcing a synchronous network hop to `auth-service` on every call or sharing a symmetric signing secret across every service. At the same time, browser clients need long-lived sessions without storing long-lived bearer tokens in `localStorage`.

## Decision

1. **ES256 asymmetric JWTs with JWKS:** `auth-service` is the sole holder of the EC P-256 private key and signs short-lived access tokens (15 min) with a `kid` header. It exposes the public key as a JWKS at `GET /internal/jwks.json`. The gateway verifies tokens locally using `jose`'s `createRemoteJWKSet` (cached in memory, automatically refreshed when an unknown `kid` appears).
2. **Gateway strips and re-injects identity headers:** On every incoming request, the gateway strips `x-user-id`, `x-user-role`, `x-internal-token`, and any `x-forwarded-user*` headers. Only after validating the JWT does it set `x-user-id`, `x-user-role`, and the shared `x-internal-token` for upstream calls. Downstream services trust identity headers only when `x-internal-token` matches using constant-time comparison.
3. **Opaque rotating refresh tokens with reuse detection:** Refresh tokens are 32 random bytes stored only as SHA-256 hashes in Postgres and sent via an `httpOnly`, `SameSite=Lax`, `Path=/api/auth` cookie (`cb_refresh`). Each `/refresh` executes in a transaction with `SELECT ... FOR UPDATE`, revoking the old token and issuing a replacement in the same `family_id`. Presenting an already-revoked token revokes the entire family and returns `401 REFRESH_REUSED`.

## Alternatives considered

- **HS256 shared secret:** Rejected because any compromised downstream service could mint tokens for any user or admin.
- **Gateway calling `auth-service` `/introspect` on every request:** Rejected because it doubles latency on hot paths and turns `auth-service` into a runtime bottleneck for bookings.
- **Stateless JWT refresh tokens:** Rejected because stolen refresh tokens cannot be reliably detected or revoked immediately without server-side state.

## Consequences

- Zero per-request RPC to `auth-service` for JWT verification; key rotation works smoothly via `kid` and JWKS refresh.
- Refresh token theft or accidental replay causes immediate revocation of the whole session family.
- Only `auth-service` holds the signing key; downstream services remain stateless and only validate `INTERNAL_TOKEN`.
- Requires managing an ES256 key pair (generated via `pnpm --filter @cinebook/auth-service keys:generate`) and ensuring `AUTH_JWKS_URL` is reachable by the gateway.
