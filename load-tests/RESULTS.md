# CineBook Load Test Results

## browse (20261221T084158Z)

- **Environment:** Docker 16 CPUs, 3.74 GiB RAM limit
- **k6 exit code:** 99
- **VUs max:** 200
- **Requests:** 75357 (312.48 req/s)
- **HTTP failed rate:** 0.00%
- **HTTP latency:** p50=64.53 ms · p95=574.28 ms · p99=1197.27 ms
- **catalog_duration:** p50=64.38 ms · p95=576.01 ms · p99=1200.42 ms
- **seat_map_duration:** p50=65.13 ms · p95=570.53 ms · p99=1185.66 ms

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

## booking-flow (20261221T084934Z) _(superseded — initial run hit 20/min per-user rate limit & `seatLayout` prop bug)_

- **Environment:** Docker 16 CPUs, 3.74 GiB RAM limit
- **k6 exit code:** 99
- **VUs max:** 150
- **Requests:** 67210 (213.04 req/s)
- **HTTP failed rate:** 42.39%
- **HTTP latency:** p50=21.22 ms · p95=318.75 ms · p99=684.51 ms
- **hold_duration:** p50=26.73 ms · p95=352.66 ms · p99=744.3 ms
- **payment_duration:** p50=68.65 ms · p95=696.26 ms · p99=1371.28 ms
- **hold_to_confirmed_duration:** p50=1531 ms · p95=3027 ms · p99=3656.35 ms
- **unexpected_errors:** 95.40%
- **seat_conflicts_409:** count=161
- **bookings_confirmed:** count=1206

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

## booking-flow (20261221T085751Z) _(superseded — tuned sleep window; see clean 090821Z run below)_

- **Environment:** Docker 16 CPUs, 3.74 GiB RAM limit
- **k6 exit code:** 99
- **VUs max:** 150
- **Requests:** 25163 (77.18 req/s)
- **HTTP failed rate:** 20.33%
- **HTTP latency:** p50=16.47 ms · p95=125.27 ms · p99=477.54 ms
- **hold_duration:** p50=23.2 ms · p95=131.71 ms · p99=429.36 ms
- **payment_duration:** p50=42.11 ms · p95=210.19 ms · p99=548.37 ms
- **hold_to_confirmed_duration:** p50=1386 ms · p95=1742.2 ms · p99=2633.56 ms
- **unexpected_errors:** 71.06%
- **seat_conflicts_409:** count=3
- **bookings_confirmed:** count=1745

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

## booking-flow (20261221T090821Z)

- **Environment:** Docker 16 CPUs, 3.74 GiB RAM limit
- **k6 exit code:** 0
- **VUs max:** 150
- **Requests:** 25417 (74.9 req/s)
- **HTTP failed rate:** 0.00%
- **HTTP latency:** p50=14.07 ms · p95=135.6 ms · p99=556.3 ms
- **hold_duration:** p50=31.04 ms · p95=202.39 ms · p99=453.41 ms
- **payment_duration:** p50=34.61 ms · p95=247.29 ms · p99=547.02 ms
- **hold_to_confirmed_duration:** p50=1376 ms · p95=1801.75 ms · p99=2885.5 ms
- **unexpected_errors:** 0.00%
- **seat_conflicts_409:** count=1
- **bookings_confirmed:** count=2876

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

## hot-seat (20261221T091604Z)

- **Environment:** Docker 16 CPUs, 3.74 GiB RAM limit
- **k6 exit code:** 0
- **VUs max:** 1000
- **Requests:** 2003 (21.02 req/s)
- **HTTP failed rate:** 0.00%
- **HTTP latency:** p50=1313.22 ms · p95=3698.98 ms · p99=3928.12 ms
- **hot_seat_201:** count=1
- **hot_seat_409:** count=999
- **hot_seat_other:** count=0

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

## hot-seat (20261221T091826Z) _(aborted in setup — 25 concurrent argon2 signups tripped auth circuit breaker; batchSize lowered to 8, see E8/E9 below)_

- **Environment:** Docker 16 CPUs, 3.74 GiB RAM limit
- **k6 exit code:** 107
- **VUs max:** 1000
- **Requests:** 175 (5.96 req/s)
- **HTTP failed rate:** 1.14%
- **HTTP latency:** p50=855.85 ms · p95=1965.18 ms · p99=3033.63 ms
- **hot_seat_201:** count=0
- **hot_seat_other:** count=0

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

## hot-seat (20261221T092037Z)

- **Environment:** Docker 16 CPUs, 3.74 GiB RAM limit
- **k6 exit code:** 0
- **VUs max:** 1000
- **Requests:** 2003 (16.18 req/s)
- **HTTP failed rate:** 0.00%
- **HTTP latency:** p50=1884.77 ms · p95=4125.2 ms · p99=4363.18 ms
- **hot_seat_201:** count=1
- **hot_seat_409:** count=999
- **hot_seat_other:** count=0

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

## hot-seat (20261221T092414Z)

- **Environment:** Docker 16 CPUs, 3.74 GiB RAM limit
- **k6 exit code:** 0
- **VUs max:** 1000
- **Requests:** 2003 (15.12 req/s)
- **HTTP failed rate:** 0.00%
- **HTTP latency:** p50=1117.84 ms · p95=3565.16 ms · p99=3712.91 ms
- **hot_seat_201:** count=1
- **hot_seat_409:** count=999
- **hot_seat_other:** count=0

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

## soak (20261221T092754Z)

- **Environment:** Docker 16 CPUs, 3.74 GiB RAM limit
- **k6 exit code:** 99
- **VUs max:** 60
- **Requests:** 124721 (136.21 req/s)
- **HTTP failed rate:** 0.01%
- **HTTP latency:** p50=13.93 ms · p95=156.08 ms · p99=525.55 ms
- **hold_duration:** p50=40.46 ms · p95=485.52 ms · p99=1646.24 ms
- **payment_duration:** p50=45.45 ms · p95=646.82 ms · p99=1244.01 ms
- **hold_to_confirmed_duration:** p50=1401 ms · p95=2962.6 ms · p99=5034.08 ms
- **unexpected_errors:** 0.05%
- **seat_conflicts_409:** count=12
- **bookings_confirmed:** count=1963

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
