# Phase 11 report

## 1. Summary

- **Part 0 (Polish & Lighthouse ≥ 90):** Rewrote `RaceGrid.tsx` and `DotBarChart.tsx` onto DPR-aware `<canvas>` elements with theme/resize redraws and `role="img"` + `aria-label` summaries (keeping the single overlaid `data-testid="race-winner-dot"` jelly animation and reduced-motion behavior). Updated `OverviewSection.tsx` with reserved heights, `"Holds created today"` + `"N confirmed"`, and upcoming-first shows collapsing started shows under `"Earlier today (N)"`. Desktop Lighthouse jumped to **100 Perf / 100 A11y** on both `/demo` (from 68) and `/admin` (from 64), with TBT `860–960 ms → 0 ms` and admin CLS `0.144 → 0.028`.
- **Part 0.3 (`booking-service/src/main.ts` review):** Reviewed lines 85–190; normal non-demo requests incur only a cheap `AsyncLocalStorage` lookup (`demoRequestContext.getStore()?.isDemo`). No edits were needed to `main.ts`, and all 3 × 1,000-VU `hot-seat` runs passed (`1 / 999 / 0` each, 0 leaks, 0 errors).
- **Part B (Invariant checker):** Built `scripts/invariants/{rules.mjs,rules.test.mjs,check.mjs}` enforcing all 8 cross-database and Redis Stream/outbox rules while ignoring `DEMO_SHOW_ID`. Unit tests pass **11/11**; live checks passed **8/8** after every load test and after E2E.
- **Part A (k6 load tests & charts):** Created `load-tests/{browse,booking-flow,hot-seat,soak}.js`, `scripts/loadtest.sh`, and `load-tests/charts/{generate.py,generate.mjs}`. Ran all 4 scenarios against the 18-container stack, appended results to `load-tests/RESULTS.md`, and generated 3 PNG charts into `docs/screenshots/`.
- **Part C (Chaos experiments):** Created `scripts/chaos/{common.sh,bg-load.mjs,realtime-probe.mjs,01..07-*.sh,run.sh}` and ran all 7 fault-injection experiments into `load-tests/CHAOS.md` (**4/7 PASS, 3 FAIL** — honestly reporting a real ungranted `pool.on('error')` crash bug in #01 & #06 and per-user `429` noise dominating #02's script error counter despite only `0.31%` real `503`s).
- **Part D, E & F (E2E, CI & documentation):** Built `apps/e2e` (Playwright desktop + Pixel 7 + `@axe-core/playwright`; **11 passed, 4 skipped by design/opt-in, 1 real axe finding** in ungranted `Header.tsx:126`), added `docker-build` matrix to `.github/workflows/ci.yml`, created `.github/workflows/e2e.yml` (using randomly generated throwaway CI secrets), curated `docs/screenshots/` (`2.0 MB`), and authored `README.md`, `docs/architecture.md`, `docs/adr/README.md`, and `docs/interview-notes.md`.

## 2. Files created

```text
.github/workflows/e2e.yml
README.md
apps/e2e/package.json
apps/e2e/playwright.config.ts
apps/e2e/tests/cinebook.spec.ts
apps/e2e/tsconfig.json
apps/web/src/design/components/DotBarChart.test.tsx
apps/web/src/design/components/RaceGrid.test.tsx
docs/adr/README.md
docs/architecture.md
docs/interview-notes.md
docs/screenshots/admin-dark.png
docs/screenshots/admin-light.png
docs/screenshots/chart-booking-latency.png
docs/screenshots/chart-browse-rps.png
docs/screenshots/chart-hot-seat-split.png
docs/screenshots/checkout-dark.png
docs/screenshots/checkout-light.png
docs/screenshots/demo-dark.png
docs/screenshots/demo-light.png
docs/screenshots/demo-run.gif
docs/screenshots/home-dark.png
docs/screenshots/home-light.png
docs/screenshots/seat-live-dark.png
docs/screenshots/seat-live-light.png
docs/screenshots/ticket-dark.png
docs/screenshots/ticket-light.png
load-tests/.gitignore
load-tests/CHAOS.md
load-tests/RESULTS.md
load-tests/booking-flow.js
load-tests/browse.js
load-tests/charts/generate.mjs
load-tests/charts/generate.py
load-tests/hot-seat.js
load-tests/soak.js
reports/phase-11-report.md
scripts/chaos/01-redis-kill.sh
scripts/chaos/02-booking-replica-kill.sh
scripts/chaos/03-payment-service-kill.sh
scripts/chaos/04-provider-down.sh
scripts/chaos/05-notification-kill.sh
scripts/chaos/06-postgres-restart.sh
scripts/chaos/07-realtime-kill.sh
scripts/chaos/bg-load.mjs
scripts/chaos/common.sh
scripts/chaos/realtime-probe.mjs
scripts/chaos/run.sh
scripts/invariants/check.mjs
scripts/invariants/rules.mjs
scripts/invariants/rules.test.mjs
scripts/loadtest.sh
```

Modified (owned or explicitly granted):

```text
.github/workflows/ci.yml                           # added docker-build matrix (9 images, linux/amd64, type=gha cache)
apps/web/src/design/components/DotBarChart.tsx     # Part 0.1 canvas rewrite
apps/web/src/design/components/RaceGrid.tsx        # Part 0.1 canvas rewrite
apps/web/src/features/admin/OverviewSection.tsx    # Part 0.1 & 0.2
package.json                                       # added invariants, loadtest, chaos, e2e scripts
pnpm-lock.yaml                                     # updated by pnpm install for @cinebook/e2e
```

## 3. Files outside my ownership that I touched

None.

- `docs/spec/00-project-spec.md` and `docs/phases/phase-11.md` were already modified/added by the user prior to Phase 11 work.
- `apps/web/tsconfig.tsbuildinfo` was restored via `git checkout -- apps/web/tsconfig.tsbuildinfo`.
- `services/booking-service/src/main.ts` was reviewed (Part 0.3) and left unmodified.
- `apps/web/src/app/layout/Header.tsx`, `packages/db/src/index.ts`, `packages/events/src/outbox.ts`, and `.prettierignore` were intentionally **not** modified; issues found there are listed in Section 7.

## 4. Commands run and results

### 4.1 Part 0.1 — Desktop Lighthouse (before vs after)

| Route | Metric | Before (Phase 10) | After (Phase 11) |
| --- | --- | ---: | ---: |
| `/demo` | Performance | 68 | **100** |
| `/demo` | Accessibility | 100 | **100** |
| `/demo` | FCP / LCP | — | `0.6 s` / `0.7 s` |
| `/demo` | TBT | `860 ms` | **`0 ms`** |
| `/demo` | CLS | `0.027` | `0.022` |
| `/demo` | DOM elements | `1,109` | **`110`** |
| `/admin` | Performance | 64 | **100** |
| `/admin` | Accessibility | 100 | **100** |
| `/admin` | FCP / LCP | — | `0.2 s` / `0.3 s` |
| `/admin` | TBT | `960 ms` | **`0 ms`** |
| `/admin` | CLS | `0.144` | **`0.028`** |
| `/admin` | DOM elements | `992` | **`215`** |

### 4.2 Part 0.3 — Review of demo wiring in `services/booking-service/src/main.ts`

Inspected lines 85–190:

- `metrics.inc` / `metrics.incConflictBucket` and `demoAwareSeatLocks.{checkTaken,acquire,release}` each perform only a single `demoRequestContext.getStore()` `AsyncLocalStorage` lookup on normal requests.
- `demoAwarePool` bypasses the wrapper entirely for callback-style `pool.connect(cb)` used internally by `pg-pool`'s `pool.query()`. For promise-style `pool.connect()`, normal requests return the unwrapped `client` immediately without monkey-patching `client.query` or `client.release`.
- `transitions` (consumer, expiry worker, cancel) uses raw `pool` and raw `seatLocks`.
- Minor observation (not a bug): `demoAwarePool`'s `Proxy` `get` trap creates a bound function on each property lookup (`query`, etc.), which is negligible next to Postgres I/O. Verified with 3 × 1,000-VU `hot-seat` runs (`1 / 999 / 0` each, 0 errors, 0 leaks) and full integration suite (**41/41** passed in `@cinebook/booking-service`).

### 4.3 `pnpm format:check` & Prettier

- Targeted check on all Phase 11 source/workflow/Markdown files: **PASS**.
  - `pnpm exec prettier --check .github/workflows/e2e.yml` → `All matched files use Prettier code style!`
  - After formatting `apps/web/src/features/admin/OverviewSection.tsx`, `load-tests/soak.js`, `scripts/chaos/{bg-load,realtime-probe}.mjs`, and `scripts/invariants/{check,rules,rules.test}.mjs`, zero Phase 11 source/doc files warned under `prettier --check --ignore-path .gitignore .`.
- Note: raw `pnpm format:check` exited `1` because `.prettierignore` (outside Phase 11 ownership) does not ignore gitignored generated artifacts (`apps/e2e/test-results/.last-run.json`, `load-tests/results/*.html`, `load-tests/results/chaos/*.json`).

### 4.4 `pnpm check` — **PASS (26/26 tasks)**

```text
@cinebook/web:test:  Test Files  19 passed (19)
@cinebook/web:test:       Tests  52 passed (52)
 Tasks:    26 successful, 26 total
Cached:    23 cached, 26 total
  Time:    38s
```

### 4.5 `node --test scripts/invariants/rules.test.mjs` — **PASS (11/11)**

```text
ℹ tests 11
ℹ suites 1
ℹ pass 11
ℹ fail 0
ℹ duration_ms 113.7382
```

### 4.6 `pnpm test:integration` — **PASS (20/20 tasks, 3m6.5s)**

```text
@cinebook/redis:test:integration:                1 passed (1),  2 passed (2)
@cinebook/mock-payment-provider:test:integration: 1 passed (1),  1 passed (1)
@cinebook/db:test:integration:                   1 passed (1),  5 passed (5)
@cinebook/events:test:integration:               1 passed (1),  6 passed (6)
@cinebook/auth-service:test:integration:         1 passed (1),  9 passed (9)
@cinebook/payment-service:test:integration:      3 passed (3),  8 passed (8)
@cinebook/catalog-service:test:integration:      1 passed (1), 15 passed (15)
@cinebook/notification-service:test:integration: 1 passed (1),  1 passed (1)
@cinebook/realtime-service:test:integration:     1 passed (1),  4 passed (4)
@cinebook/gateway:test:integration:              1 passed (1), 10 passed (10)
@cinebook/booking-service:test:integration:      5 passed (5), 41 passed (41)
 Tasks:    20 successful, 20 total
Cached:    9 cached, 20 total
  Time:    3m6.485s
```

*(Total: 110 tests across 17 test files — 14 `*.integration.test.*` files plus 3 unit files run under `test:integration`.)*

### 4.7 Load tests (`load-tests/RESULTS.md`)

All runs executed on Docker Desktop (`16 CPUs`, `3.74 GiB RAM limit`; 6 unrelated containers `ledger-*`/`quickbite_*` were also running on the host VM). Every run was followed by `pnpm invariants` (**8/8 PASS**).

| Scenario | Run ID | VUs | Reqs (RPS) | Errors | Latency | Checks / Notes |
| --- | --- | ---: | --- | --- | --- | --- |
| `browse` | `20261221T084158Z` | 0→200 | 75,357 (312.48/s) | `0.00%` | `p50` 64.53 ms · `p95` 574.28 ms · `p99` 1,197.27 ms | `catalog_duration` p95 576.01 ms (>200 ms), `seat_map_duration` p95 570.53 ms (>300 ms); 8/8 invariants |
| `booking-flow` | `20261221T090821Z` | 50→150 | 25,417 (74.9/s) | `0.00%` unexpected | hold `p95` **202.39 ms** · pay `p95` **247.29 ms** · h→c `p95` **1,801.75 ms** | **Exit 0**, 2,876 confirmed, 1 × 409; 8/8 invariants |
| `hot-seat` #1 (`E7`) | `20261221T091604Z` | 1,000 | 2,003 (21.02/s) | `0.00%` | `p50` 1,313.22 ms · `p95` 3,698.98 ms · `p99` 3,928.12 ms | **`201=1, 409=999, other=0`**; 8/8 invariants |
| `hot-seat` #2 (`E8`) | `20261221T092037Z` | 1,000 | 2,003 (16.18/s) | `0.00%` | `p50` 1,884.77 ms · `p95` 4,125.2 ms · `p99` 4,363.18 ms | **`201=1, 409=999, other=0`**; 8/8 invariants |
| `hot-seat` #3 (`E9`) | `20261221T092414Z` | 1,000 | 2,003 (15.12/s) | `0.00%` | `p50` 1,117.84 ms · `p95` 3,565.16 ms · `p99` 3,712.91 ms | **`201=1, 409=999, other=0`**; 8/8 invariants |
| `soak` (15 min) | `20261221T092754Z` | 60 | 124,721 (136.21/s) | `0.05%` unexpected (`0.01%` HTTP) | hold `p95` 485.52 ms · pay `p95` 646.82 ms · h→c `p95` **2,962.6 ms** | 1,963 confirmed, 12 × 409; **0 memory leaks**; 8/8 invariants |

*Soak memory stability (`load-tests/results/soak-20261221T092754Z-docker-stats.csv`, midpoint 7.5 min → end 15 min):* every CineBook container leveled off flat or shrank — e.g. `booking-1` `188.2 → 166.4 MiB (-11.6%)`, `booking-2` `151.0 → 156.2 MiB (+3.4%)`, `booking-3` `150.1 → 153.8 MiB (+2.5%)`, `gateway` `165.7 → 166.3 MiB (+0.4%)`, `payment-service` `153.1 → 151.2 MiB (-1.2%)`, `payment-worker` `145.6 → 99.9 MiB (-31.4%)`, `postgres` `143.7 → 143.9 MiB (+0.1%)`, `redis` `24.2 → 22.0 MiB (-9.3%)`, `catalog-service` `128.8 → 129.3 MiB (+0.4%)`, `booking-worker-1/2` `+3.5%` / `+3.0%`, `web` `+0.4%`.

*(Superseded exploratory runs kept transparently in `load-tests/RESULTS.md`: `booking-flow` `084934Z`/`085751Z` and aborted `hot-seat` `091826Z`.)*

### 4.8 Chaos experiments (`load-tests/CHAOS.md`)

| # | Experiment | Verdict | Summary | Invariants |
| --- | --- | --- | --- | --- |
| 01 | Redis killed 60 s | **FAIL** | `holds=37 (201=35, err=46, p95=3630ms), confirmed=20`; Redis restarted in `10s`, but 7 containers exited due to missing `pool.on('error')` + idle-in-tx outbox relay waiting on Redis (`FATAL 25P03`). | 7/8 (Rule 8 outbox unpublished while relays stopped; **0 dupes, 0 orphaned payments**) |
| 02 | Booking replica killed 30 s | **FAIL** *(script counter)* | `holds=639 (201=117, 409=1, 503=2 [0.31%], 429=519)`, `seatsErr=0/639`, `holdP50=16ms`, `holdP95=64ms`, `confirmed=60`. Real failover error rate was **0.31%** (`<1%`); 6-user loop hit `20/min` & `10/min` per-user rate limits. | **8/8 PASS** |
| 03 | `payment-service` killed 60 s | **PASS** | Recovered in `31s`; sagas finished, 0 stuck payments. | **8/8 PASS** |
| 04 | Provider down 60 s (`/v1/_control/mode`) | **PASS** | `pays=106 (201=20, 502=7, 503=46, 429=33), confirmed=20`; recovered in `1s`. | **8/8 PASS** |
| 05 | `notification-service` killed 60 s | **PASS** | `confirmed=29`, recovered in `21s`; all emails arrived with 0 duplicates. | **8/8 PASS** |
| 06 | Postgres restarted | **FAIL** | `confirmed=7976 → 7976` (**0 data loss**), Postgres healthy in `13s` (`<=30s`), but the same 7 containers exited on `57P01` disconnect (missing `pool.on('error')`). | **8/8 PASS** (post-restart) |
| 07 | Realtime replica killed | **PASS** | Socket.IO client reconnected in **`301 ms`**, `receivedSeatLockedAfterReconnect: true`, `realtime-1` restarted in `16s`. | **8/8 PASS** |

### 4.9 Playwright E2E (`apps/e2e`, local Chrome + `E2E_VIDEO=off`)

- Full run (`task-3190`) + re-run of selector-fixed Tests 2 & 4 (`task-3211`):
  - **Passed (11):** #1 guest browse (desktop + mobile), #2 full journey + QR + cancel/refund (desktop + mobile), #3 two-browser live seat race (desktop), #4 payment fail + seat freed (desktop + mobile), #6 admin overview + USER 403 (desktop + mobile), #7 demo race 100 (desktop + mobile).
  - **Skipped (4):** #3 mobile (desktop-only concurrency test), #5 expiry × 2 (opt-in via `E2E_TEST_EXPIRY=1` with `HOLD_TTL_SEC=30`), #8 mobile (desktop axe run once).
  - **Failed (1 — real bug):** #8 desktop axe smoke passed `home`, `movie`, `seats`, `demo`, and `checkout` with **0 serious/critical violations**, and flagged `ticket` (`/bookings/:id`): `label-content-name-mismatch` (WCAG 2.5.3, `serious`) on `apps/web/src/app/layout/Header.tsx:126` (`aria-label="Account menu for Axe User"` does not include visible text `"AU"`).

Post-E2E invariants (`pnpm invariants`):

```text
Summary: 8/8 passed, 0 failed
```

### 4.10 Secret scan (`gitleaks detect` via Docker)

```text
10:51AM INF 11 commits scanned.
10:51AM INF scanned ~11836825 bytes (11.84 MB) in 1m1.2s
10:51AM WRN leaks found: 2
```

Both findings (inspected with `--redact`) are harmless false positives from earlier commits:
1. `services/mock-payment-provider/src/app.test.ts:23` (commit `53185763`, `phase07`): test fixture `webhookSecret`.
2. `services/catalog-service/.env.example:10-11` (commit `34e532b2`, `phase03`): empty `TMDB_READ_TOKEN=` followed by the next line.

No real secrets exist in committed history or uncommitted Phase 11 files (`e2e.yml` generates throwaway CI passwords at runtime with `crypto.randomBytes(12)`).

## 5. Tests

- **Root invariants unit tests:** `node --test scripts/invariants/rules.test.mjs` — **11 passed, 0 failed**.
- **`@cinebook/web`:** **19/19 test files, 52/52 passed** (including new `RaceGrid.test.tsx` and `DotBarChart.test.tsx`).
- **Integration (Testcontainers):** **20/20 Turbo tasks, 110/110 tests passed** (see Section 4.6).
- **E2E (`@cinebook/e2e`):** **11 passed, 4 skipped, 1 failed** (real WCAG 2.5.3 finding in ungranted `Header.tsx:126`). Typecheck (`tsc -p tsconfig.json --noEmit`): **PASS**.

## 6. Deviations from the spec or phase file

- **Charts generator:** Generated PNG charts using Python 3 + Pillow (`load-tests/charts/generate.py`) alongside the Node helper (`generate.mjs`) to avoid adding native canvas dependencies (`chartjs-node-canvas`) to the repo.
- **Playwright browser on local Windows host:** `cdn.playwright.dev` stalled at `0%` downloading Playwright Chromium v1260 and ffmpeg v1013. Added optional `E2E_BROWSER_CHANNEL` and `E2E_VIDEO=off` env toggles in `apps/e2e/playwright.config.ts` so local runs can use installed Google Chrome while CI keeps default Playwright Chromium + `video: 'retain-on-failure'`.
- **Test 8 left strictly failing on `ticket`:** Did not weaken or suppress the `@axe-core/playwright` rule to hide the real WCAG 2.5.3 issue in ungranted `Header.tsx:126`.
- **CI / GitHub README render (Acceptance #5 & #6):** No branch was pushed to GitHub yet (awaiting user approval before committing/pushing), so CI workflow runs and rendered GitHub README screenshots remain pending push.
- **Public demo password in `README.md`:** Documented the seeded local Compose default (`demo@cinebook.dev` / `change-me-demo-password`), confirmed distinct from `ADMIN_PASSWORD` and not a real secret.

## 7. Requested changes to earlier phases

1. **`packages/db/src/index.ts` (critical — Chaos #01 & #06):** `createPool()` does not register a `pool.on('error', ...)` listener. When Postgres restarts (`57P01`) or terminates an idle-in-transaction connection (`FATAL 25P03`), Node emits an unhandled `'error'` event and exits with code 1, crashing `booking-1/2/3`, `booking-worker-1/2`, `payment-service`, and `payment-worker`. Add `pool.on('error', (err) => logger.warn({ err }, 'pg pool error'))`.
2. **`packages/events/src/outbox.ts` (Chaos #01):** Outbox relay holds a Postgres transaction open (`BEGIN … FOR UPDATE SKIP LOCKED`) while awaiting Redis `XADD`. When Redis is stopped, the idle transaction hits `idle_in_transaction_session_timeout = 10s` and Postgres kills the backend (`25P03`). Publish to Redis outside the DB transaction (or enforce a short Redis command timeout < 10 s and commit/rollback cleanly).
3. **`infra/compose/*.yml` (operational resilience):** Add `restart: unless-stopped` to app/worker services so transient crashes auto-recover without manual intervention.
4. **`apps/web/src/app/layout/Header.tsx:126` (E2E Test 8 axe finding):** The account menu button renders visible initials inside `<button aria-label="Account menu for ${user.name}">`, violating WCAG 2.5.3 (`label-content-name-mismatch`). Wrap the initials in `<span aria-hidden="true">` or include the visible initials in the accessible name.
5. **`.prettierignore`:** Add `load-tests/results` and `apps/e2e/test-results` (and `apps/e2e/playwright-report`) so `pnpm format:check` ignores gitignored generated artifacts.
6. **`scripts/chaos/bg-load.mjs` (minor test-harness improvement):** Expand the simulated user pool beyond 6 users (e.g. 40+ users) so `02-booking-replica-kill.sh` measures failover strictly without triggering per-user `20/min` hold and `10/min` payment rate limits.

## 8. Open questions / risks

- **GitHub push required for Acceptance #5 & #6:** Once the user approves committing and pushing Phase 11, verify both `.github/workflows/ci.yml` (`docker-build` matrix + `test:integration`) and `.github/workflows/e2e.yml` on GitHub Actions, note the E2E runner duration, and check Mermaid/image rendering in `README.md`. *(Note: `e2e.yml` will hit the `Header.tsx:126` axe failure on Test 8 until requested change #4 is applied.)*
- **Single-VM resource limits:** `browse` (`p95` 574 ms) and `soak` hold/pay `p95` (485 ms / 647 ms) crossed the 200–300 ms targets on this 3.74 GiB Docker VM running 18 CineBook containers plus 6 unrelated containers. Re-running on a dedicated host or in Phase 12 deployment will yield cleaner read-latency baselines.

## 9. How to run what this phase built

```bash
# 1. Start the 18-container stack (use Git Bash on Windows)
COMPOSE_PROFILES=app ./scripts/dev.sh up
./scripts/wait-for-healthy.sh

# 2. Check cross-database invariants & rule unit tests
node --test scripts/invariants/rules.test.mjs
pnpm invariants

# 3. Run load tests (k6 in Docker) and regenerate charts
pnpm loadtest browse
pnpm loadtest booking-flow
pnpm loadtest hot-seat
pnpm loadtest soak
python load-tests/charts/generate.py

# 4. Run chaos experiments (use Git Bash on Windows)
pnpm chaos all

# 5. Run Playwright E2E + axe (use E2E_BROWSER_CHANNEL=chrome E2E_VIDEO=off locally if Playwright CDN is slow)
E2E_BASE_URL=http://localhost:3000 pnpm e2e

# Optional live hold-expiry E2E test (start booking services with HOLD_TTL_SEC=30 first):
E2E_TEST_EXPIRY=1 E2E_BASE_URL=http://localhost:3000 pnpm e2e

# 6. Tear down
COMPOSE_PROFILES=app ./scripts/dev.sh down
```
