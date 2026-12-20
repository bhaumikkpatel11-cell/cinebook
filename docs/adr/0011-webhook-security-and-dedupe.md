# ADR 0011 — Webhook Security and Deduplication

## Status

Accepted

## Context

`payment-service` exposes `POST /webhooks/provider` for asynchronous payment and refund outcomes. Webhooks can be forged, replayed, delivered out of order, or delivered multiple times (the `dupe` scenario sends the same event 5 times).

## Decision

1. **HMAC-SHA256 signing over timestamp + exact raw body**
   - Every webhook carries `x-cb-signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<rawBody>">` signed with shared `WEBHOOK_SECRET`.
   - `payment-service` mounts `/webhooks/provider` using `express.raw` **before** `express.json()` so verification runs against the exact wire bytes.
   - Signatures are compared with `crypto.timingSafeEqual` (constant-time compare) to prevent timing side channels; invalid signatures return `401 BAD_SIGNATURE`.

2. **Replay window**
   - Requests with `|now - t| > 300 s` are rejected with `401 STALE_WEBHOOK`.

3. **Database-backed event deduplication**
   - Inside one transaction, `payment-service` executes `INSERT INTO webhook_events (provider_event_id, type, payload) VALUES ($1, $2, $3::jsonb) ON CONFLICT (provider_event_id) DO NOTHING`.
   - Duplicate deliveries return `200 { duplicate: true }` immediately without touching `payments` or `outbox`.

4. **Strict state-machine guards**
   - Even for new event IDs, transitions require the locked payment row (`FOR UPDATE`) to be in the exact valid source state (`PROCESSING → SUCCEEDED | FAILED`, `REFUND_PENDING → REFUNDED`). Out-of-order or already-final events are recorded and ignored with `200`.

## Consequences

- **Pros:** Defends against forgery, replay attacks, duplicate delivery bursts, and out-of-order webhooks while keeping webhook acknowledgments fast.
- **Cons:** Both provider and `payment-service` must keep clocks reasonably synchronized (within 5 minutes) and rotate `WEBHOOK_SECRET` carefully.
