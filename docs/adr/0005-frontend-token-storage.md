# ADR 0005: Frontend Token Storage (Memory Access Token + httpOnly Refresh Cookie)

- **Status:** Accepted
- **Date:** 2026-12-20

## Context

CineBook uses short-lived ES256 JWT access tokens (15 min) and rotating opaque refresh tokens (7 days). Browser applications must decide where to store these tokens while balancing XSS resistance, CSRF protection, reload persistence, and smooth UX when concurrent API requests encounter an expired access token.

## Decision

1. **Access token in memory only:** The React app keeps `accessToken` and `user` exclusively inside an in-memory Zustand store (`src/lib/auth/store.ts`). It is never written to `localStorage` or `sessionStorage`.
2. **Refresh token in an `httpOnly` cookie:** `auth-service` sets `cb_refresh` with `HttpOnly`, `SameSite=Lax`, `Path=/api/auth`, and `Secure` (in HTTPS deployments). JavaScript cannot read it.
3. **Silent session restore & single-flight retry:** On app startup, the app calls `POST /api/auth/refresh` to recover the session after a page reload. When any non-auth API call returns `401`, concurrent callers share a single in-flight refresh promise (`refreshSessionSingleFlight`), preventing accidental refresh-token reuse detection (`REFRESH_REUSED`). If refresh succeeds, each original request is retried once; if it fails, the session clears and the user is redirected to `/login?next=<path>`.
4. **Proactive refresh:** A timer refreshes the access token 60 s before expiry while the tab is visible.

## Alternatives considered

- **Access token in `localStorage`:** Rejected because any XSS vulnerability can exfiltrate the bearer token directly and trivially impersonate the user.
- **Session cookie for all API calls:** Viable, though JWT bearer tokens keep gateway verification stateless and let downstream/WebSocket handshakes verify identity cleanly.

## Consequences

- **XSS mitigation:** Refresh tokens cannot be stolen via `document.cookie`, and access tokens disappear if the tab closes.
- **CSRF defense:** `SameSite=Lax`, cookie scoping to `Path=/api/auth`, and JSON-only endpoints (`Content-Type: application/json`) block cross-site form POSTs.
- **Same-origin proxy required:** In dev, Vite proxies `/api` to the gateway; in production/Compose, Caddy serves `dist/` and proxies `/api/*` to `gateway:8080`, so cookies remain first-party.
- **Reload flicker tradeoff:** Guarded routes briefly display a spinner while the initial silent refresh completes.
