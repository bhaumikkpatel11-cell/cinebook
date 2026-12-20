# ADR 0010 — Saga Choreography and Compensation

## Status

Accepted

## Context

Completing a CineBook booking spans three separate databases (`cinebook_booking`, `cinebook_payment`, `cinebook_notification`) plus an external payment provider. Distributed 2PC transactions would couple service availability and hold locks across HTTP calls.

## Decision

We implement the booking–payment–notification flow using **event-driven saga choreography** over `stream:booking` and `stream:payment`:

```mermaid
sequenceDiagram
  participant User
  participant Booking as booking-service
  participant Payment as payment-service
  participant Provider as mock-payment-provider
  participant Notif as notification-service

  User->>Booking: POST /bookings/hold (PENDING)
  User->>Payment: POST /payments (CREATED -> PROCESSING)
  Payment->>Provider: POST /v1/intents
  Provider-->>Payment: webhook payment.succeeded / payment.failed
  Payment->>Booking: stream:payment (payment.succeeded / payment.failed)
  alt payment.succeeded & still PENDING
    Booking->>Booking: CONFIRMED
    Booking->>Notif: stream:booking (booking.confirmed)
    Notif-->>User: Email + QR + PDF ticket
  else payment.succeeded & hold already EXPIRED
    Booking->>Payment: stream:booking (booking.late_payment)
    Payment->>Provider: POST /v1/refunds
    Provider-->>Payment: webhook refund.succeeded
    Payment->>Notif: stream:payment (payment.refunded)
  else payment.failed
    Booking->>Booking: FAILED (seats released)
  end
  opt user cancels CONFIRMED booking (>2h before show)
    User->>Booking: POST /bookings/:id/cancel
    Booking->>Payment: stream:booking (booking.cancelled)
    Booking->>Notif: stream:booking (booking.cancelled)
    Payment->>Provider: POST /v1/refunds
    Provider-->>Payment: webhook refund.succeeded
    Payment->>Notif: stream:payment (payment.refunded)
  end
```

### Why choreography instead of an orchestrator

- At three services with a linear happy path and two simple compensations (late payment → refund, cancellation → refund), choreography keeps each service autonomous and avoids creating a central orchestrator service and database.
- Compensation triggers (`booking.late_payment`, `booking.cancelled`) are persisted atomically via each service's transactional outbox.

## Consequences

- **Pros:** No distributed locks or cross-service DB reads; late payments never double-book an expired seat and always trigger an automatic refund; cancellations cleanly release seats and refund asynchronously.
- **Cons:** Debugging multi-step flows requires propagating `x-request-id` and inspecting stream/outbox state; eventual consistency means the client polls (or listens over Socket.IO in Phase 9).
