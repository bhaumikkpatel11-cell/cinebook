# ADR 0013 — Parallel Expiry Workers (`SKIP LOCKED`) and Reconciliation

- **Status:** Accepted
- **Date:** 2026-12-20

## Context

In an at-least-once distributed booking and payment saga, two failure classes must be handled cleanly without relying on operator intervention:

1. **Abandoned holds:** Users select seats, close the tab, and never click Pay. Lazy expiry during the next hold attempt guarantees correctness for the _same_ seat, but leaves stale `PENDING` rows showing `"held"` on the seat map and in My bookings until someone else clicks those seats.
2. **Missed saga transitions:** Webhooks can be dropped (`lost` scenario), a service can crash between inserting a `CREATED` payment row and calling the provider, or a `payment.succeeded` event can be delayed past the hold expiry.

## Decision

### 1. Belt-and-braces expiry: lazy expiry + `booking-worker` (`ROLE=worker`)

We keep lazy expiry inside the hold transaction (guarantees correctness even if all workers are down) and add two dedicated `booking-worker` replicas running the same image with `ROLE=worker`. Every ~5 s (with ±15% jitter), each worker runs a short transaction:

```sql
SELECT id FROM bookings
WHERE status = 'PENDING' AND expires_at < now()
ORDER BY id
LIMIT 100
FOR UPDATE SKIP LOCKED
```

`FOR UPDATE SKIP LOCKED` lets multiple workers drain large expiry backlogs in parallel without blocking or deadlocking each other. Seats are locked in ascending `seat_code` order, marked inactive, `bookings.status` flips to `EXPIRED` (`HOLD_EXPIRED`), and one `booking.expired` outbox row is written per booking. Redis keys are released strictly **after** Postgres commits. Metrics are recorded in Redis (`metrics:booking:expired_total` + per-minute buckets).

### 2. Reconciliation worker (`payment-worker`, `ROLE=worker`)

A single active reconciliation pass runs every 15 s guarded by a Redis lock (`lock:reconcile`, compare-and-delete Lua release). It applies four rules (100 rows per rule per pass):

- **Rule 1 — Stuck `PROCESSING` (> 30 s):** Query `GET /v1/intents/:providerRef`. If terminal (`succeeded`/`failed`), apply the **same** `applyPaymentEvent` transition function used by webhooks, with synthetic event ID `recon:<paymentId>:<status>`. Late real webhooks record safely in `webhook_events` and produce no duplicate outbox event.
- **Rule 2 — Stuck `CREATED` (> 2 min):** Query `GET /v1/intents?reference=<paymentId>`. If found, link `provider_ref` and move to `PROCESSING` (then let Rule 1 settle it if already terminal). If missing, mark `FAILED` (`NEVER_SUBMITTED`) and emit `payment.failed`.
- **Rule 3 — Money without a ticket (`SUCCEEDED` > 2 min):** Query `GET /internal/bookings/:id`. If booking is `EXPIRED`, `FAILED`, or `CANCELLED`, start the automatic refund path. If booking is still active `PENDING`, re-emit `payment.succeeded` to re-drive the saga.
- **Rule 4 — Ticket without money (`CONFIRMED` booking without `SUCCEEDED`/`REFUND*` payment):** **Never auto-repair.** Log an error and increment `metrics:payment:anomalies`. Automatically cancelling a confirmed ticket or charging a customer without human review risks severe financial and trust harm when a bug or data inconsistency caused the mismatch.

## Consequences

- Abandoned holds clear from seat maps and My bookings within ~5–10 s (plus `booking.expired` broadcasts to live viewers).
- Dropped webhooks (`lost`) and mid-flight crashes self-heal automatically within about a minute.
- Rule 4 surfaces critical accounting anomalies immediately for human investigation without risking silent destructive repairs.
- Splitting `ROLE=api` and `ROLE=worker` keeps background batch load isolated from API latency while reusing the exact same container images and migrations.
