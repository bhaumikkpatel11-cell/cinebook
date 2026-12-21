# Phase 11 — Prove it & document it: load tests, chaos tests, E2E, CI, polish, README

> Read `docs/spec/00-project-spec.md` fully first. **The spec changed:** the last phase was split
> (11 = prove & document, 12 = deploy). Replace your copy.
>
> This phase produces the **evidence** a recruiter or interviewer will look at: measured numbers,
> failure experiments with pass/fail results, an end-to-end test suite, and a README that tells the story.
> Every number written in the README must come from a run you actually did in this phase.

## Files this phase OWNS
```
/load-tests/**                         (k6 scripts, runner, results summaries, charts)
/scripts/chaos/**                      (chaos scenarios)
/scripts/invariants/**                 (cross-database invariant checker)
/scripts/loadtest.sh
/apps/e2e/**                           (Playwright package @cinebook/e2e)
/.github/workflows/e2e.yml
/README.md
/docs/architecture.md
/docs/adr/README.md                    (ADR index)
/docs/interview-notes.md
/docs/screenshots/**
/reports/phase-11-report.md
```
### Grants (only these, only as described)
```
/apps/web/src/design/components/RaceGrid.tsx (+ test)     Part 0.1
/apps/web/src/design/components/DotBarChart.tsx (+ test)  Part 0.1
/apps/web/src/features/admin/OverviewSection.tsx          Part 0.1, 0.2
/apps/web/src/features/demo/DemoPage.tsx                  Part 0.1 (only to use the new grid)
/.github/workflows/ci.yml                                 Part E (add jobs)
/package.json  (root)                                     add scripts: e2e, loadtest, chaos, invariants
/services/booking-service/src/main.ts                     Part 0.3 only if the review asks for a change
```

---

## Part 0 — Polish from the Phase 10 review
### 0.1 Fast dot grids (Lighthouse: `/demo` 68, `/admin` 64)
Draw `RaceGrid` (1,000 dots) and the dot charts (`DotBarChart` and the admin conflict chart) on a **`<canvas>`**
(devicePixelRatio-aware, theme colors read from CSS variables, redrawn on theme change and resize), instead of
one DOM element per dot. Keep: the same look, the winner's jelly (animate just that dot on the canvas, or overlay one
DOM element for it), `role="img"` + an `aria-label` summary, reduced-motion behaviour, and the props API.
Targets: Lighthouse desktop Performance **≥ 90** on `/demo` and `/admin`; admin CLS < 0.1 (reserve heights).

### 0.2 Admin overview clarity
- KPI labels: "Bookings today" → **"Holds created today"** with sub-line "N confirmed"; keep revenue as is.
- Today's shows: show **upcoming shows first** (sorted by time), with already-started shows collapsed under
  "Earlier today (N)". Limit to 20 with "Show all".

### 0.3 Review the demo wiring in booking-service
Phase 10 made the production booking path aware of the demo through proxies around the pool, metrics and seat
locks in `main.ts` (and a connection leak was found and fixed there). Write a short review in the report:
is any demo logic on the normal request path beyond a cheap `AsyncLocalStorage` check? Run the booking test suites
plus `hot-seat` (Part A) with demo code paths active. Only change `main.ts` if you find a real problem, and explain it.

---

## Part A — Load tests (k6, `load-tests/`)
Run k6 with Docker (`grafana/k6` image) on the `cinebook` network, so nothing needs to be installed.
`scripts/loadtest.sh <scenario>` exports **temporary** higher rate limits through shell env vars (shell env overrides
`.env` in Compose interpolation), restarts only the gateway, runs the scenario, saves results, then restores the
gateway. Each run writes `load-tests/results/<scenario>-<date>.json` (gitignored) and the k6 web-dashboard HTML
export, and **appends a human summary** to `load-tests/RESULTS.md` (committed): machine specs (CPU, RAM, Docker
memory limit), scenario, VUs, duration, RPS, p50/p95/p99, error rate, and the checks.

Scenarios:
1. **`browse.js`** — read traffic: ramp 0 → 200 VUs over 1 min, hold 3 min. Mix: movie list (with city/genre),
   movie detail, shows by date, show detail, seat map, availability. Thresholds: catalog p95 < 200 ms,
   seat map p95 < 300 ms, errors < 1 %.
2. **`booking-flow.js`** — realistic buyers: `setup()` creates a pool of users; 50 → 150 VUs over 5 min; each VU signs
   in, picks a random upcoming show and 1–4 random free seats (from the seat map), holds, pays `ok`, polls until
   CONFIRMED. Thresholds: hold p95 < 300 ms, payment create p95 < 300 ms, hold→confirmed p95 < 3 s, errors < 2 %
   (409 `SEAT_TAKEN` counts as an expected outcome, not an error; report it separately).
3. **`hot-seat.js`** — the stampede: 1,000 VUs, one iteration each, all released at the same moment (`shared-iterations`
   with a start barrier), holding the same seat through the gateway. Custom counters for 201 / 409 / other. Check:
   **exactly one 201**. Run it 3 times; report each.
4. **`soak.js`** — 60 VUs of `booking-flow` for 15 min. Every 30 s sample `docker stats` (CPU, memory per container) into
   the results. Report memory growth per service (flag anything growing > 20 % without levelling off).

After **every** scenario, run the invariant checker (Part B) and paste its output.

Charts: for README use, produce 3 PNG charts from the k6 JSON (latency percentiles over time for `booking-flow`, RPS for
`browse`, the 201/409 split for `hot-seat`) with a small Node script in `load-tests/charts/` (for example with
`chartjs-node-canvas`, or `vega-lite` + `vl-convert`), saved to `docs/screenshots/`.

---

## Part B — Invariant checker (`scripts/invariants/`)
`pnpm invariants` connects as the admin role to each service database (read-only queries) and to Redis, and prints
PASS/FAIL per rule, exiting non-zero on any FAIL:
1. No seat is active twice for a show (`booking_seats`, guaranteed by the index — verify anyway).
2. Every CONFIRMED booking has exactly one SUCCEEDED (or later REFUND_*) payment, and the amounts match.
3. Every SUCCEEDED payment whose booking is not CONFIRMED is REFUND_PENDING/REFUNDED, or younger than 2 minutes.
4. No PENDING booking expired more than 60 s ago (the expiry worker keeps up).
5. No payment stuck in CREATED/PROCESSING for more than 3 minutes.
6. Every CONFIRMED booking produced exactly one confirmation email (`notifications` table) — duplicates are a FAIL.
7. Streams: pending = 0 for every group (after a short settle wait), and `stream:dlq` is empty.
8. Outbox: no unpublished row older than 10 s.
(Ignore demo-show rows everywhere.) Unit-test the rule logic with fixtures.

---

## Part C — Chaos experiments (`scripts/chaos/`)
One script per experiment, each: start background load (a lighter `booking-flow`), inject the failure, wait, recover,
let the system settle, run the **invariant checker**, and print a single verdict line. Results appended to
`load-tests/CHAOS.md` (what was done, what users saw — error rate and latency during the failure — recovery time, invariants).
1. **Redis killed** for 60 s during load → bookings continue (slower); 0 double bookings; recovers after restart.
2. **One booking replica killed** during load → gateway failover; error rate during the event < 1 %.
3. **payment-service killed** for 60 s mid-saga → after restart all sagas complete; no stuck payments.
4. **Provider down** (`_control/mode down`) for 60 s → clean 502s, then normal; invariants pass.
5. **notification-service killed** for 60 s → emails arrive after restart; **no duplicates**.
6. **Postgres restarted** → every service's readiness recovers within 30 s; no lost confirmed bookings.
7. **Realtime instance killed** → browsers reconnect (measure with a small socket.io client script) and keep receiving events.
`pnpm chaos all` runs them in sequence.

---

## Part D — End-to-end tests (`apps/e2e`, Playwright)
Run against the Compose stack (`E2E_BASE_URL`, default `http://localhost:3000`). Chromium + one mobile viewport (Pixel 7).
1. Guest browses: home → search → movie → date → showtime chip → seat map renders.
2. Full journey: sign up → hold 2 seats → checkout `ok` → ticket with QR → My bookings lists it → cancel → refund shown.
3. Two browsers race for the same seat: one wins, the other gets the conflict toast; the seat turns amber live in the
   loser's window without a reload.
4. Payment `fail` → declined screen → seats free again.
5. Hold expiry (start the stack with `HOLD_TTL_SEC=30` for this test via env) → expired UI.
6. Admin: sign in as admin → overview numbers render → USER gets 403 on `/admin`.
7. Demo: run 100 → exactly one green dot and "Double bookings 0".
8. Accessibility smoke: `@axe-core/playwright` on home, movie, seats, checkout, ticket, demo → no serious/critical violations.
Traces and videos kept on failure. `pnpm e2e` runs them.

---

## Part E — CI (`.github/workflows/`)
- `ci.yml` (granted): add a job that builds every Docker image for `linux/amd64` (cache with `type=gha`), and make
  `test:integration` run on every push (already there — confirm).
- `e2e.yml` (new): on push to `main` and `workflow_dispatch`: start the Compose stack (fallback movies, no secrets
  needed; generate throwaway JWT keys and `.env` files in the job), wait for health, run Playwright, upload the report
  and traces as artifacts, always tear down. Note in the report how long it takes on GitHub's runner.
- Add status badges for both workflows to the README.

---

## Part F — Documentation
### `README.md` (the most important file of the project; write it for a recruiter who has 60 seconds)
1. **Title + one-line pitch** + badges + the **demo GIF** (`docs/screenshots/demo-run.gif`, from Phase 10).
2. **"The problem"** in 3 lines: 1,000 users, one seat; exactly one wins; nobody is charged twice; nothing is lost on a crash.
3. **Results at a glance** — a table with real measured numbers: hot-seat (1 winner of 1,000, with and without Redis),
   booking-flow p95s and throughput, browse p95 and RPS, chaos experiments passed (7/7 or the honest count),
   tests count (unit / integration / E2E), Lighthouse scores.
4. **Live demo** — a placeholder section "Live demo: coming soon" (Phase 12 fills the link) plus the demo account email
   (`demo@cinebook.dev`) and its password **written here on purpose** (it is a public demo account; make sure the seeded
   demo password is not a secret used anywhere else).
5. **Architecture** — Mermaid diagram (services, Redis Streams, Postgres DBs, workers, realtime), 5–6 bullets of the key design decisions with links to ADRs.
6. **How a booking stays correct** — Mermaid sequence diagram of hold → pay → webhook → confirm, and the 3 layers
   (Redis lock, partial unique index, row locks) + lazy expiry + idempotency + outbox/inbox, in plain words.
7. **Screenshots** — 6 of the best (home, seat map live, checkout, ticket, admin, demo), dark theme, from `docs/screenshots/`.
8. **Tech stack** table.
9. **Run it locally** — prerequisites and 3 commands (with the Windows / Git Bash note), and the URLs (app, Mailpit).
10. **Testing** — what each layer tests and how to run it (unit, integration with Testcontainers, E2E, load, chaos, invariants).
11. **Project structure** tree (short).
12. **Limitations & next steps** (honest: single Postgres server, no real payments, TMDB availability in India,
    things you would do at real scale: read replicas, partitioning, sharding by city, Kafka if throughput demanded…).
13. **Credits** — TMDB attribution sentence and logo.

### `docs/architecture.md`
Longer version: component diagram, data ownership per service, event catalog table, state machines (booking, payment) as
Mermaid, failure modes and how each is handled (table: failure → detection → recovery → evidence link).

### `docs/adr/README.md`
Index of ADRs 0001–0014 with one-line summaries.

### `docs/interview-notes.md`
15–20 likely interview questions with concise answers grounded in this codebase (file paths + numbers). For example:
"Why not just a DB lock?", "What if Redis and Postgres disagree?", "Why READ COMMITTED?", "How do you prevent double
charges?", "What happens if the server crashes after charging but before confirming?", "How does the outbox work?",
"How would you scale to 100× traffic?", "Why Redis Streams and not Kafka?", "How do you know it works?" (→ the tests and the numbers).

### `docs/screenshots/`
Copy the best screenshots from `reports/phase-*/` (dark + light), the demo GIF, and the 3 charts. Keep total size < 8 MB
(compress PNGs).

---

## Acceptance criteria (paste results in the report)
1. `pnpm format:check`, `pnpm check`, `pnpm test:integration` pass; `pnpm e2e` passes against the Compose stack (paste the summary).
2. Lighthouse desktop after 0.1: `/demo` and `/admin` Performance ≥ 90 (paste before/after).
3. All 4 load scenarios run; paste the `RESULTS.md` entries; `hot-seat` = exactly one 201 in all 3 runs.
4. All 7 chaos experiments run; paste the `CHAOS.md` verdicts and invariant outputs. A failed experiment is **not** hidden:
   report it, analyse the cause, and fix it if the fix is inside your ownership/grants; otherwise list it in "Requested changes".
5. CI: push a branch, paste links or screenshots of both workflows passing (or the exact failure and why).
6. README renders correctly on GitHub (check the Mermaid diagrams and images in a pushed branch); paste a screenshot of the top of it.
7. `git status --porcelain` shows only owned or granted files; nothing secret committed (run a quick secret scan, for example
   `gitleaks detect` via Docker, and paste the result).

## Report
Write `reports/phase-11-report.md` using the spec's section 12 template.
