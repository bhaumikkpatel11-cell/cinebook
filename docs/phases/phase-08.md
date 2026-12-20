# Phase 08 — Checkout, ticket & my bookings UI (+ Phase 06/07 follow-ups)

> Read `docs/spec/00-project-spec.md` fully first (no spec change this phase). Match the approved
> **Checkout** and **Ticket & my bookings** screens in `docs/design/` closely.

## Goal
1. **Part 0 (backend):** a late payment also expires the booking; internal service calls fail over
   across the 3 booking replicas; all Dockerfiles switch to `turbo prune --docker` so adding a dependency
   never needs a Dockerfile edit again.
2. **Part 0 (frontend):** seat page performance back above 90, plus the small seat-page fixes.
3. **Checkout page** with the hold countdown, test-mode payment outcomes, live payment progress and
   every result state.
4. **Ticket page** with the pixel check, dot QR, PDF download, add-to-calendar and cancel → refund.
5. **My bookings** with tabs and pagination, and the "My bookings" nav link.

## Files this phase OWNS
```
/apps/web/src/features/checkout/**
/apps/web/src/features/bookings/**
/apps/web/src/lib/payment/**
/services/gateway/src/routes.d/notification.routes.ts
/reports/phase-08-report.md
/reports/phase-08-screens/**
/pnpm-lock.yaml                         (through pnpm only)
```
### Grants (only these, only as described)
```
# Part 0 backend
/services/booking-service/src/services/transitions.ts            0.1
/services/booking-service/tests/booking.integration.test.ts      0.1 (add a test)
/services/booking-service/tests/saga.integration.test.ts         0.1 (update the late-payment test)
/packages/http/src/client.ts  (+ its test)                       0.2
/infra/compose/50-payments.yml                                   0.2 (BOOKING_URL list) + Part D env
/services/*/Dockerfile, /apps/web/Dockerfile                     0.3
# Part 0 frontend
/apps/web/src/design/components/Seat.tsx  (+ Seat.test.tsx)      0.4
/apps/web/src/design/components/DotHeading.tsx                   0.5
/apps/web/src/features/seats/SeatMap.tsx                         0.4
/apps/web/src/features/seats/SeatSelectionPage.tsx  (+ test)     0.5
# Part D
/services/notification-service/src/app.ts                        ticket PDF endpoint
/services/notification-service/src/ticket/render.ts              reuse for the endpoint; add web link to emails
/services/notification-service/src/services/notifier.ts          add web link to emails
/services/notification-service/src/config.ts                     WEB_URL, BOOKING_URL list
```

---

## Part 0 — backend follow-ups
### 0.1 A late payment also expires the booking
In the Phase 07 live test, after a late payment the booking stayed `PENDING` (with a past `expires_at`)
while the payment was refunded. In `transitions.confirm`, when the booking is PENDING but expired, the
same transaction must: set it `EXPIRED` (`close_reason = 'HOLD_EXPIRED'`), deactivate its seats, write
outbox `booking.expired` **and** `booking.late_payment`, then return `LATE`. Release its Redis keys after
commit. Update the saga late-payment test to assert `EXPIRED` + `REFUNDED`, and add a booking test.

### 0.2 Internal calls fail over across booking replicas
`payment-service` and `notification-service` call only `http://booking-1:4003`, so stopping booking-1
delayed emails. Extend `httpClient` in `@cinebook/http`: `baseUrl` may be a comma-separated list;
round-robin across it; on connection errors before a response (`ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`,
`EHOSTUNREACH`, `ECONNRESET`) try the next URL (each URL at most once per call); keep the existing
timeout and GET-retry behaviour. Unit test with 3 local fake servers (one stopped). In
`50-payments.yml` set `BOOKING_URL` to all three replicas for both services.

### 0.3 Dockerfiles that never need editing again
Every new workspace dependency so far forced a hand edit of `COPY packages/x/package.json` lines.
Convert **all** service Dockerfiles and `apps/web/Dockerfile` to the standard Turborepo pattern:
- stage `prune`: copy the repo, run `turbo prune @cinebook/<name> --docker`;
- stage `deps`: copy `out/json/` + `out/pnpm-lock.yaml`, `pnpm install --frozen-lockfile`;
- stage `build`: copy `out/full/`, `turbo run build --filter=@cinebook/<name>`, then
  `pnpm deploy --filter @cinebook/<name> --prod /out`;
- stage `runtime`: unchanged (non-root, healthcheck), and keep the web image on Caddy.
Use a BuildKit cache mount for the pnpm store. Every image must still build for amd64 and arm64, and
the runtime image sizes should not grow by more than 10 % (report before/after sizes).

## Part 0 — frontend follow-ups
### 0.4 Seat page performance (Lighthouse Performance was 71, TBT 1,100 ms)
Each of the 216+ seats mounted a Motion component. Make `Seat` a plain `<button>` styled with CSS; mount
Motion **only** while a seat is animating (the jelly on select, the shake on conflict), or use CSS keyframes
for both. Keep the same look, states, accessibility and memoization. Target: Lighthouse Performance ≥ 90
and TBT < 200 ms on the seat page (desktop). Report before/after.

### 0.5 Small seat-page fixes
- Wrap the page body in a `<main>` landmark (Accessibility 98 → 100).
- 390 px header: back button, title (truncated with an ellipsis) and theme toggle on **one** row.
- "YOUR HOLD EXPIRED" heading in the `red` token: let `DotHeading` accept a `tone` prop
  (`default` | `red` | `green` | `muted`) instead of fighting class precedence.

---

## Part A — Checkout (`/checkout/:bookingId`, `features/checkout`, signed-in only)
### Data
`GET /api/bookings/:id` (booking + seats + total + `expiresAt`), `GET /api/shows/:showId` (movie, theater,
screen, time, layout tiers), and `GET /api/payments?bookingId=` (resume an existing payment).
Redirect if the booking is not PENDING: CONFIRMED → `/bookings/:id`; anything else → `/bookings/:id`
(it will show the right status).

### Layout (match the design)
- Header: back arrow (to the seat page) + "CHECKOUT" in Doto + theme toggle.
- **Hold card:** "SEATS HELD FOR YOU" + `HoldTimer` at large size (Doto ~84 px) with the 30-dot bar,
  red under 60 s, and the sentence "Pay before the timer runs out, or seats F7 and F8 go back on sale."
  (real seat codes).
- **Pay with card:** "PAY WITH" heading + amber outlined "TEST MODE" badge, and a radio group (real
  `role="radio"` items with arrow-key support) of 4 outcomes:
  `ok` "Pay successfully — booking is confirmed and your ticket is emailed",
  `fail` "Card declined — booking fails and the seats are released",
  `slow` "Slow bank (8 s) — the confirmation arrives late; your hold keeps the seats",
  `dupe` "Duplicate confirmation × 5 — the provider retries; you are charged exactly once".
  Under it: "CineBook uses a simulated payment provider, so no real money moves."
- **Summary aside:** poster (real or `DotPoster`), movie title (Doto), date · time, theater · screen,
  "F7, F8 · Prime × 2" lines per tier, total in Doto, **"Pay ₹678"** (green), **"Release seats"**
  (outline), and the small mono "system" box: `booking · PENDING`, `idempotency-key · 3f2a…` (the key
  for the current attempt), `expires_at · 18:07:30 (server)`. These are real values, not decoration.

### Pay flow (`lib/payment/usePayment.ts`)
- One Idempotency-Key per attempt, reused on network retries (same rule as holds).
- `POST /api/payments { bookingId, scenario }`:
  - 201 → **processing state**: the pay card turns into a live progress list with dot animations:
    "Payment created" → "Waiting for bank confirmation…" → "Booking confirmed". Poll
    `GET /api/bookings/:id` and `GET /api/payments/:id` every 1 s (max 45 s; back off to 3 s after 15 s).
  - 409 `PAYMENT_EXISTS` → resume polling that payment.
  - 409 `BOOKING_NOT_PAYABLE` → refetch the booking and show its state.
  - 502 `PROVIDER_UNAVAILABLE` → "The payment provider is not responding. Try again." with a retry button
    (new key).
- **Outcomes:**
  - booking CONFIRMED → success toast and navigate to `/bookings/:id` (the ticket plays its pop animation).
  - payment FAILED / booking FAILED → "PAYMENT DECLINED" (red Doto), "Your seats were released.",
    button "Pick seats again" (→ seat page).
  - booking EXPIRED with payment SUCCEEDED / REFUND_PENDING / REFUNDED → "YOUR HOLD EXPIRED BEFORE THE
    PAYMENT ARRIVED", "We're refunding ₹678 automatically.", link "View booking".
  - 45 s without a final state → "Still waiting for the bank. We'll email you when it's confirmed." with a
    link to My bookings (never leave a spinner forever).
- Timer reaches 0 before paying → the hold-expired state from Phase 06's design (red heading, "Pick seats again").
- "Release seats" → `DELETE /api/bookings/:id/hold` → back to the seat page with a toast.

---

## Part B — Ticket (`/bookings/:id`, `features/bookings`, signed-in only) — match "Ticket & my bookings"
Desktop: the ticket card on the left and the My bookings list on the right (as in the design). Phone: ticket
first, list below.

### Ticket card
- **CONFIRMED:** `PixelCheck` with the pop animation, "Booking confirmed · <user name>", start time in big
  Doto + "showtime", movie title (Doto), "date · theater, city", inner card with the 3-column grid
  (Screen / Seats / Tier), the **`DotQR`** encoding `cinebook:booking:<id>` (it must scan), the ticket code
  `CB-XXXX-XXXX` (from the booking id) + "scan at the entrance", and two buttons:
  - **Download PDF** → `GET /api/tickets/:bookingId.pdf` (Part D);
  - **Add to calendar** → a client-side `.ics` file (title, start, end = start + runtime, location).
- **CANCELLED:** `StatusBadge`, refund line from `GET /api/payments?bookingId=` ("Refund of ₹678 processed"
  or "Refund in progress"), no QR.
- **EXPIRED / FAILED:** status badge + short explanation + "Book again" link; no QR.
- **PENDING:** "Payment not finished" + remaining time + "Complete payment" → `/checkout/:id`.
- **Cancel booking** (CONFIRMED and more than 2 h before the show): outline button → confirmation `Modal`
  ("Cancel booking? ₹678 will be refunded to your original payment method.") → `POST /api/bookings/:id/cancel`
  → the card switches to CANCELLED and polls the payment until REFUNDED (max 30 s).
  Inside the 2-hour window the button is replaced by "Cancellation closes 2 hours before the show."

---

## Part C — My bookings (`/bookings`, and the right column of `/bookings/:id`)
- "MY BOOKINGS" Doto heading, tabs **Upcoming / Past / Cancelled** (`?tab=`), data from
  `GET /api/me/bookings?status=…` with cursor paging ("Load more" button).
- Rows like the design: dot thumbnail in the movie's hue (or the poster), title in Doto, "date · time · theater",
  "seats · tier", status badge (CONFIRMED green, CANCELLED red, EXPIRED amber, FAILED red, PENDING cyan), and
  the amount, "Refunded" or "Not charged". Rows link to `/bookings/:id`. PENDING rows show "Complete payment · 3:12 left".
- Empty states per tab (dot style).
- Under the list: "Cancelling a confirmed booking up to 2 hours before showtime refunds the full amount to your
  original payment method."
- `routes.tsx` exports a nav item **"My bookings"** (`auth: 'user'`), which makes the header link appear.

---

## Part D — Backend support for the ticket (granted notification files)
- `GET /tickets/:bookingId.pdf` in notification-service: identity via `trustInternal`; fetch the booking
  (`/internal/bookings/:id`); not the owner → 404; not CONFIRMED → 409; else stream the same PDF the email uses
  (`Content-Disposition: attachment; filename="cinebook-ticket-<short>.pdf"`).
- `notification.routes.ts`: `GET /api/tickets/:bookingId.pdf` → `user`, rewrite to `/tickets/:bookingId.pdf`,
  `target: 'SERVICE_NOTIFICATION_URL'`, `targetDefault: 'http://localhost:4006'`; add the env var to the gateway
  in `50-payments.yml`.
- Emails get a "View your ticket" button linking to `${WEB_URL}/bookings/<id>` (`WEB_URL` default
  `http://localhost:3000`).

---

## Part E — Tests (Vitest + Testing Library + MSW)
1. Checkout: renders booking, tiers, total, timer; the radio group works with arrow keys.
2. Pay `ok` → processing list → navigates to the ticket once the booking is CONFIRMED.
3. Pay `fail` → "PAYMENT DECLINED" + "Pick seats again".
4. Network error then success → the **same** Idempotency-Key is sent twice.
5. 409 `PAYMENT_EXISTS` → resumes polling the existing payment.
6. Late outcome (booking EXPIRED + payment REFUND_PENDING) → refund message.
7. 45 s without a final state (fake timers) → the "still waiting" message, polling stops.
8. Non-PENDING booking on `/checkout/:id` → redirected to `/bookings/:id`.
9. Ticket CONFIRMED: QR renders (the encoded string matches), the ticket code is derived correctly, the PDF link
   points to `/api/tickets/<id>.pdf`, the `.ics` contains the right DTSTART/DTEND.
10. Cancel flow: the modal appears, cancel is called, the card switches to CANCELLED and shows the refund once REFUNDED.
11. Inside the 2-hour window → no cancel button, the explanation shows.
12. My bookings: tabs change `?tab=` and the query; "Load more" appends the next cursor page; empty states.
13. Seat (0.4): states and accessibility unchanged; Motion is not mounted for idle seats.

---

## Acceptance criteria (run every one; paste results in the report)
1. Part 0.1–0.2: booking, saga and http tests pass; the live late-payment check ends with booking **EXPIRED** and
   payment **REFUNDED**.
2. Part 0.3: every image builds (`docker buildx build --platform linux/amd64,linux/arm64` for at least
   booking-service, payment-service and web; `docker compose build` for all); paste the before/after image sizes.
3. `pnpm format:check`, `pnpm check`, `pnpm test:integration` pass for the whole repo.
4. Compose stack up. In the browser at `http://localhost:3000` as the demo user, the **full journey**:
   movie → seats → hold → checkout → pay `ok` → ticket (QR scans with a phone camera or a QR decoder; say which)
   → Download PDF works → email in Mailpit has the "View your ticket" link → My bookings lists it → cancel →
   refund shown on the ticket and a refund email in Mailpit. Then `fail`, `slow` and `dupe` journeys (paste the outcome of each).
5. Stop booking-1, pay with `ok` → the confirmation email arrives without waiting for booking-1 to return.
6. Lighthouse desktop: seat page (before/after 0.4), checkout page, ticket page — Performance and Accessibility.
7. Screenshots in `reports/phase-08-screens/`: checkout dark + light, checkout processing, payment declined,
   ticket dark + light, ticket at 390 px, cancelled ticket with refund, My bookings (Upcoming and Cancelled tabs),
   seat page at 390 px (0.5 header). List differences from the design for each.
8. `./scripts/dev.sh down`; `git status --porcelain` shows only owned or granted files.

## Report
Write `reports/phase-08-report.md` using the spec's section 12 template, plus
**"10. Visual differences vs. design"**.
