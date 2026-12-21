# CineBook Chaos Experiment Results

Each experiment runs real booking traffic against the 18-container Compose stack, injects a failure, observes errors/latency, restores the component, lets the system settle, and runs the 8-rule cross-database invariant checker.

## 01. Redis killed for 60s — **FAIL**

- **Injected:** Stopped `cinebook-redis-1` for 60 s during concurrent booking load.
- **Observed:** holds=37 (201=35, 409=0, err=46 [124.32%], p95=3630ms), confirmed=20
- **Recovery:** Redis restarted in 10s. Crashed containers (missing pool.on('error') / idle tx timeout): cinebook-payment-worker-1 cinebook-payment-service-1 cinebook-booking-worker-1-1 cinebook-booking-worker-2-1 cinebook-booking-3-1 cinebook-booking-1-1 cinebook-booking-2-1

### Invariants

```text

CineBook Invariant Check
========================
[PASS] #1 No duplicate active seats per show — 0 duplicates
[PASS] #2 Every CONFIRMED booking has 1 matching settled payment — all CONFIRMED bookings match
[PASS] #3 No unrefunded SUCCEEDED payment for non-CONFIRMED booking (>2m) — 0 orphaned SUCCEEDED payments
[PASS] #4 No PENDING booking expired >60s ago — expiry worker keeping up
[PASS] #5 No payment stuck in CREATED/PROCESSING >3m — 0 stuck payments
[PASS] #6 Every CONFIRMED booking has 1 confirmation email (no dupes) — all confirmed bookings emailed once
[PASS] #7 Streams pending=0 and stream:dlq empty — 5 groups clean, dlq=0
[FAIL] #8 No unpublished outbox row older than 10s — booking:01a29808-503a-7709-af95-a7cce39dee49 (booking.held) age=90s; booking:01a29808-503a-71c5-893a-a91bcf5dd611 (booking.held) age=90s; booking:01a29808-5038-7a25-8b0d-518b10a2042a (booking.held) age=90s; booking:01a29808-503c-7946-9cde-b60631d05df6 (booking.held) age=90s; booking:01a29808-503d-70bf-b136-91daab1c13a0 (booking.held) age=90s
------------------------
Summary: 7/8 passed, 1 failed
```

## 02. One booking replica killed — **FAIL**

- **Injected:** Stopped `cinebook-booking-1-1` for 30 s during concurrent booking load. _(Initial run; see final isolated run below.)_
- **Observed:** holds=116 (201=53, 409=60, err=587 [506.03%], p95=301ms), confirmed=0
- **Recovery:** Gateway failed over to booking-2/3; booking-1 healthy again in 40s.

### Invariants

```text

CineBook Invariant Check
========================
[PASS] #1 No duplicate active seats per show — 0 duplicates
[PASS] #2 Every CONFIRMED booking has 1 matching settled payment — all CONFIRMED bookings match
[PASS] #3 No unrefunded SUCCEEDED payment for non-CONFIRMED booking (>2m) — 0 orphaned SUCCEEDED payments
[PASS] #4 No PENDING booking expired >60s ago — expiry worker keeping up
[PASS] #5 No payment stuck in CREATED/PROCESSING >3m — 0 stuck payments
[PASS] #6 Every CONFIRMED booking has 1 confirmation email (no dupes) — all confirmed bookings emailed once
[PASS] #7 Streams pending=0 and stream:dlq empty — 5 groups clean, dlq=0
[PASS] #8 No unpublished outbox row older than 10s — outbox relays caught up
------------------------
Summary: 8/8 passed, 0 failed
```

## 03. payment-service killed for 60s — **PASS**

- **Injected:** Stopped `cinebook-payment-service-1` for 60 s mid-saga during booking load.
- **Observed:** holds=161 (201=105, err=32), pays=102 (201=20, err=82), confirmed=15
- **Recovery:** payment-service restarted & healthy in 31s; reconciliation & outbox caught up.

### Invariants

```text

CineBook Invariant Check
========================
[PASS] #1 No duplicate active seats per show — 0 duplicates
[PASS] #2 Every CONFIRMED booking has 1 matching settled payment — all CONFIRMED bookings match
[PASS] #3 No unrefunded SUCCEEDED payment for non-CONFIRMED booking (>2m) — 0 orphaned SUCCEEDED payments
[PASS] #4 No PENDING booking expired >60s ago — expiry worker keeping up
[PASS] #5 No payment stuck in CREATED/PROCESSING >3m — 0 stuck payments
[PASS] #6 Every CONFIRMED booking has 1 confirmation email (no dupes) — all confirmed bookings emailed once
[PASS] #7 Streams pending=0 and stream:dlq empty — 5 groups clean, dlq=0
[PASS] #8 No unpublished outbox row older than 10s — outbox relays caught up
------------------------
Summary: 8/8 passed, 0 failed
```

## 05. notification-service killed for 60s — **PASS**

- **Injected:** Stopped `cinebook-notification-service-1` for 60 s during booking load.
- **Observed:** holds201=94, pays201=29, confirmed=29, holdErr=703
- **Recovery:** Restarted & healthy in 21s; queued booking.confirmed emails delivered without duplicates.

### Invariants

```text

CineBook Invariant Check
========================
[PASS] #1 No duplicate active seats per show — 0 duplicates
[PASS] #2 Every CONFIRMED booking has 1 matching settled payment — all CONFIRMED bookings match
[PASS] #3 No unrefunded SUCCEEDED payment for non-CONFIRMED booking (>2m) — 0 orphaned SUCCEEDED payments
[PASS] #4 No PENDING booking expired >60s ago — expiry worker keeping up
[PASS] #5 No payment stuck in CREATED/PROCESSING >3m — 0 stuck payments
[PASS] #6 Every CONFIRMED booking has 1 confirmation email (no dupes) — all confirmed bookings emailed once
[PASS] #7 Streams pending=0 and stream:dlq empty — 5 groups clean, dlq=0
[PASS] #8 No unpublished outbox row older than 10s — outbox relays caught up
------------------------
Summary: 8/8 passed, 0 failed
```

## 06. Postgres restarted — **FAIL**

- **Injected:** Executed `docker restart cinebook-postgres-1`.
- **Observed:** confirmed bookings before=7976, after=7976.
- **Recovery:** Postgres restarted in 13s (target <=30s). Crashed containers (missing pool.on('error') on Postgres disconnect): cinebook-payment-worker-1 cinebook-payment-service-1 cinebook-booking-worker-1-1 cinebook-booking-worker-2-1 cinebook-booking-3-1 cinebook-booking-1-1 cinebook-booking-2-1

### Invariants

```text

CineBook Invariant Check
========================
[PASS] #1 No duplicate active seats per show — 0 duplicates
[PASS] #2 Every CONFIRMED booking has 1 matching settled payment — all CONFIRMED bookings match
[PASS] #3 No unrefunded SUCCEEDED payment for non-CONFIRMED booking (>2m) — 0 orphaned SUCCEEDED payments
[PASS] #4 No PENDING booking expired >60s ago — expiry worker keeping up
[PASS] #5 No payment stuck in CREATED/PROCESSING >3m — 0 stuck payments
[PASS] #6 Every CONFIRMED booking has 1 confirmation email (no dupes) — all confirmed bookings emailed once
[PASS] #7 Streams pending=0 and stream:dlq empty — 5 groups clean, dlq=0
[PASS] #8 No unpublished outbox row older than 10s — outbox relays caught up
------------------------
Summary: 8/8 passed, 0 failed
```

## 07. Realtime instance killed — **FAIL**

- **Injected:** Stopped `cinebook-realtime-1-1` while a Socket.IO client was connected through the gateway. _(Initial probe used wrong room event `'join'` instead of `'show:join'`; fixed and re-run below — see final PASS.)_
- **Observed:** {"reconnected":true,"reconnectMs":314,"receivedSeatLockedAfterReconnect":false,"targetSeat":"J1"}
- **Recovery:** realtime-1 restarted & healthy in 19s.

### Invariants

```text

CineBook Invariant Check
========================
[PASS] #1 No duplicate active seats per show — 0 duplicates
[PASS] #2 Every CONFIRMED booking has 1 matching settled payment — all CONFIRMED bookings match
[PASS] #3 No unrefunded SUCCEEDED payment for non-CONFIRMED booking (>2m) — 0 orphaned SUCCEEDED payments
[PASS] #4 No PENDING booking expired >60s ago — expiry worker keeping up
[PASS] #5 No payment stuck in CREATED/PROCESSING >3m — 0 stuck payments
[PASS] #6 Every CONFIRMED booking has 1 confirmation email (no dupes) — all confirmed bookings emailed once
[PASS] #7 Streams pending=0 and stream:dlq empty — 5 groups clean, dlq=0
[PASS] #8 No unpublished outbox row older than 10s — outbox relays caught up
------------------------
Summary: 8/8 passed, 0 failed
```

## 02. One booking replica killed — **FAIL** _(final run; per-user 429s dominated script error counter)_

- **Injected:** Stopped `cinebook-booking-1-1` for 30 s during concurrent booking load.
- **Observed:** holds=639 (`201=117`, `409=1`, `503=2` [`0.31%`], `429=519` per-user limit), `seatsErr=0/639`, `holdP50=16ms`, `holdP95=64ms`, `pays201=60`, `pay:429=57`, `confirmed=60`. _(Real gateway failover error rate during replica kill was **0.31%**, `< 1%` target; the 6-user loop triggered the `20/min` hold & `10/min` payment per-user rate limits.)_
- **Recovery:** Gateway failed over to booking-2/3; booking-1 healthy again in 40s.

### Invariants

```text

CineBook Invariant Check
========================
[PASS] #1 No duplicate active seats per show — 0 duplicates
[PASS] #2 Every CONFIRMED booking has 1 matching settled payment — all CONFIRMED bookings match
[PASS] #3 No unrefunded SUCCEEDED payment for non-CONFIRMED booking (>2m) — 0 orphaned SUCCEEDED payments
[PASS] #4 No PENDING booking expired >60s ago — expiry worker keeping up
[PASS] #5 No payment stuck in CREATED/PROCESSING >3m — 0 stuck payments
[PASS] #6 Every CONFIRMED booking has 1 confirmation email (no dupes) — all confirmed bookings emailed once
[PASS] #7 Streams pending=0 and stream:dlq empty — 5 groups clean, dlq=0
[PASS] #8 No unpublished outbox row older than 10s — outbox relays caught up
------------------------
Summary: 8/8 passed, 0 failed
```

## 07. Realtime instance killed — **PASS**

- **Injected:** Stopped `cinebook-realtime-1-1` while a Socket.IO client was connected through the gateway.
- **Observed:** {"reconnected":true,"reconnectMs":301,"receivedSeatLockedAfterReconnect":true,"targetSeat":"J1"}
- **Recovery:** realtime-1 restarted & healthy in 16s.

### Invariants

```text

CineBook Invariant Check
========================
[PASS] #1 No duplicate active seats per show — 0 duplicates
[PASS] #2 Every CONFIRMED booking has 1 matching settled payment — all CONFIRMED bookings match
[PASS] #3 No unrefunded SUCCEEDED payment for non-CONFIRMED booking (>2m) — 0 orphaned SUCCEEDED payments
[PASS] #4 No PENDING booking expired >60s ago — expiry worker keeping up
[PASS] #5 No payment stuck in CREATED/PROCESSING >3m — 0 stuck payments
[PASS] #6 Every CONFIRMED booking has 1 confirmation email (no dupes) — all confirmed bookings emailed once
[PASS] #7 Streams pending=0 and stream:dlq empty — 5 groups clean, dlq=0
[PASS] #8 No unpublished outbox row older than 10s — outbox relays caught up
------------------------
Summary: 8/8 passed, 0 failed
```

## 04. Payment provider down for 60s — **PASS**

- **Injected:** Set `mock-payment-provider` `/v1/_control/mode` to `down` for 60 s during booking load.
- **Observed:** pays=106 (201=20, 502=7, otherErr=79 [46×503 + 33×429]), confirmed=20
- **Recovery:** Restored `normal` mode in 1s; bookings recovered cleanly.

### Invariants

```text

CineBook Invariant Check
========================
[PASS] #1 No duplicate active seats per show — 0 duplicates
[PASS] #2 Every CONFIRMED booking has 1 matching settled payment — all CONFIRMED bookings match
[PASS] #3 No unrefunded SUCCEEDED payment for non-CONFIRMED booking (>2m) — 0 orphaned SUCCEEDED payments
[PASS] #4 No PENDING booking expired >60s ago — expiry worker keeping up
[PASS] #5 No payment stuck in CREATED/PROCESSING >3m — 0 stuck payments
[PASS] #6 Every CONFIRMED booking has 1 confirmation email (no dupes) — all confirmed bookings emailed once
[PASS] #7 Streams pending=0 and stream:dlq empty — 5 groups clean, dlq=0
[PASS] #8 No unpublished outbox row older than 10s — outbox relays caught up
------------------------
Summary: 8/8 passed, 0 failed
```
