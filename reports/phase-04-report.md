# Phase 04 report

## 1. Summary

- Completed Part 0 fix in `services/catalog-service/src/shows/generator.ts`: wrapped each `(screen, day)` insert loop in `withTransaction` with per-slot `SAVEPOINT` handling for exclusion conflicts (`23P01`), and added an optional `beforeSlotInsert` hook tested by a new rollback integration test (`14. Part 0`).
- Built `@cinebook/web` (`apps/web`) using React 19, Vite 6, React Router 7, TanStack Query 5, Zustand 5, Tailwind CSS v4, Motion 12, and self-hosted `@fontsource` webfonts (`Doto`, `Inter`, `JetBrains Mono`).
- Implemented the full dot-matrix design system (`tokens.css`, `global.css`, `motion.ts`, 18 reusable components including `DotPoster`, `DotHeading`, `AsciiArt`, `Seat`, `HoldTimer`, `DotQR`, `PixelCheck`, `DotBarChart`, `RaceGrid`, `Modal`, `Toast`) plus a dev-only `/dev/gallery` route verified to be excluded from production builds (`NO_GALLERY_IN_DIST`).
- Built the dynamic feature route registry (`import.meta.glob`), app shell with theme toggle (no-flash inline script), API client with Zod contract validation and single-flight 401 refresh, memory-only auth store, and four screens (`HomePage`, `MoviePage`, `LoginPage`, `AboutPage`) plus `NotFoundPage` / error boundary.
- Containerized `@cinebook/web` with a multi-arch (`linux/amd64,linux/arm64`) Caddy image (`apps/web/Dockerfile`, `apps/web/Caddyfile`, `infra/compose/30-web.yml`) and documented memory-only token storage in `docs/adr/0005-frontend-token-storage.md`.
- Verified end-to-end flows on both `http://localhost:5173` (Vite dev) and `http://localhost:3000` (Caddy container), captured 14 screenshots across 1440 px and 390 px, and tuned CLS from `0.484` to `0.041` — achieving **Performance 99 / Accessibility 100 / Best Practices 96** on desktop Lighthouse.

## 2. Files created

```text
apps/web/
  Caddyfile
  Dockerfile
  index.html
  package.json
  tsconfig.json
  vite.config.ts
  vitest.config.ts
  public/tmdb/tmdb-logo-placeholder.svg
  src/
    main.tsx
    test/setup.ts
    app/
      App.tsx
      providers.tsx
      registry.ts
      registry.test.ts
      router.tsx
      errors/NotFound.tsx
      layout/
        AppShell.tsx
        Footer.tsx
        Header.tsx
        NavLinks.tsx
        ThemeToggle.tsx
        ThemeToggle.test.tsx
    design/
      global.css
      motion.ts
      tokens.css
      components/
        AsciiArt.tsx
        Button.tsx
        Card.tsx
        DotBarChart.tsx
        DotHeading.tsx
        DotPoster.tsx
        DotQR.tsx
        DotQR.test.tsx
        Feedback.tsx
        HoldTimer.tsx
        HoldTimer.test.tsx
        Input.tsx
        Logo.tsx
        Modal.tsx
        Pill.tsx
        PixelCheck.tsx
        RaceGrid.tsx
        Seat.tsx
        Seat.test.tsx
        StatusBadge.tsx
        Toast.tsx
        index.ts
    features/
      about/AboutPage.tsx
      about/routes.tsx
      auth/LoginPage.tsx
      auth/LoginPage.test.tsx
      auth/routes.tsx
      gallery/GalleryPage.tsx
      gallery/routes.tsx
      home/HomePage.tsx
      home/HomePage.test.tsx
      home/routes.tsx
      movie/MoviePage.tsx
      movie/MoviePage.test.tsx
      movie/routes.tsx
    lib/
      ascii.ts
      city.ts
      format.ts
      hash.ts
      theme.ts
      api/client.ts
      api/errors.ts
      api/queryClient.ts
      auth/guards.tsx
      auth/refresh.ts
      auth/refresh.test.ts
      auth/store.ts

docs/adr/0005-frontend-token-storage.md
infra/compose/30-web.yml
reports/phase-04-report.md
reports/phase-04-screens/
  about-dark-1440.png
  about-light-1440.png
  gallery-dark-1440.png
  gallery-light-1440.png
  home-dark-1440.png
  home-dark-390.png
  home-light-1440.png
  movie-dark-1440.png
  movie-dark-390.png
  movie-light-1440.png
  notfound-dark-1440.png
  notfound-light-1440.png
  signin-dark-1440.png
  signin-light-1440.png
```

Updated via `pnpm install`: `pnpm-lock.yaml`.

### Dependencies added to `apps/web/package.json` (beyond core stack)

- `lucide-react` — crisp stroke icons (search, map pin, sun/moon, star, play, close) matching the monochrome design system.
- `qrcode` (+ `@types/qrcode`) — generates QR matrix modules rendered as custom SVG dots in `DotQR`.
- `@fontsource/doto`, `@fontsource/inter`, `@fontsource/jetbrains-mono` — self-hosted webfonts to avoid external font CDN requests and runtime privacy/availability issues.
- `msw`, `@testing-library/react`, `@testing-library/jest-dom`, `@testing-library/user-event`, `jsdom` — component/page tests mocking `/api/*` at the network layer.

## 3. Files outside my ownership that I touched

None outside the Phase 04 ownership list and explicit Part 0 grants:

- `services/catalog-service/src/shows/generator.ts` (Part 0 grant — per-`(screen, day)` transaction + `SAVEPOINT` for `23P01` + optional `beforeSlotInsert` test hook).
- `services/catalog-service/tests/catalog.integration.test.ts` (Part 0 grant — added rollback test #14).

### `git status --porcelain` (before writing this report)

```text
 M pnpm-lock.yaml
 M services/catalog-service/src/shows/generator.ts
 M services/catalog-service/tests/catalog.integration.test.ts
?? apps/
?? docs/adr/0005-frontend-token-storage.md
?? infra/compose/30-web.yml
?? reports/phase-04-screens/
```

## 4. Commands run and results

### 1. `pnpm install` — **PASS**

```text
Packages: +197 -12
Done in 24.3s using pnpm v9.15.9
```

### 2. `pnpm format:check` — **PASS**

```text
> cinebook@ format:check E:\project\cinebook
> prettier --check .

Checking formatting...
All matched files use Prettier code style!
```

### 3. `pnpm check` (lint + typecheck + unit tests, final run after visual/CLS edits) — **PASS**

```text
lint:      11 successful, 11 total
typecheck: 18 successful, 18 total (cached where unchanged)
test:      19 successful, 19 total (including @cinebook/web: 9 files, 12 tests passed)
Time:      12.638s
```

### 4. `pnpm test:integration` — **PASS**

```text
@cinebook/db:test:integration:              Test Files 1 passed (1), Tests 5 passed (5)
@cinebook/redis:test:integration:           Test Files 1 passed (1), Tests 2 passed (2)
@cinebook/auth-service:test:integration:    Test Files 1 passed (1), Tests 9 passed (9)
@cinebook/gateway:test:integration:         Test Files 1 passed (1), Tests 8 passed (8)
@cinebook/catalog-service:test:integration: Test Files 1 passed (1), Tests 13 passed (13)
  (includes: 14. Part 0: rolls back entire (screen, day) on mid-day failure and completes cleanly on rerun)
Tasks: 13 successful, 13 total (1m39.815s)
```

### 5. `pnpm --filter @cinebook/web build` bundle size table (from final Docker build) — **PASS**

| Asset | Raw | Gzipped |
|---|---:|---:|
| `dist/index.html` | 1.26 kB | 0.58 kB |
| `dist/assets/index-BxMsSxQy.css` | 95.82 kB | 43.11 kB |
| `dist/assets/motion-CFTwa4Jf.js` | 0.15 kB | 0.15 kB |
| `dist/assets/Card-BPccxSJk.js` | 0.32 kB | 0.26 kB |
| `dist/assets/AsciiArt-CuIys2zP.js` | 1.99 kB | 1.12 kB |
| `dist/assets/AboutPage-C7wJne1-.js` | 2.80 kB | 1.15 kB |
| `dist/assets/LoginPage-Bc5yyeLE.js` | 5.79 kB | 2.37 kB |
| `dist/assets/MoviePage-DraN72KJ.js` | 7.75 kB | 3.10 kB |
| `dist/assets/HomePage-B6AQlsNU.js` | 8.13 kB | 3.31 kB |
| `dist/assets/city-Cd3kkbvB.js` | 8.21 kB | 3.36 kB |
| `dist/assets/query-qDmPNvxq.js` | 89.45 kB | 22.98 kB |
| `dist/assets/react-B_nOr16C.js` | 105.59 kB | 35.63 kB |
| `dist/assets/index-BH8TtA-M.js` | 260.47 kB | 84.22 kB |

- **Initial JS for Home route:** `84.22 + 35.63 + 22.98 + 3.36 + 3.31 + 1.12 + 0.15` = **150.77 kB gzipped** (under the 250 kB budget).
- Production gallery exclusion check (`Select-String -Path apps\web\dist\assets\*.js -Pattern "GalleryPage|dev/gallery"`): **`NO_GALLERY_IN_DIST`**.

### 6. `docker buildx build --platform linux/amd64,linux/arm64 -f apps/web/Dockerfile -t cinebook/web:test .` — **PASS**

```text
#54 exporting manifest list sha256:c510ab63e7e9e67b6ba32843cb51bbaf0dcda7e52e1ac7d28a1e933e10f8cb8f
#54 naming to docker.io/cinebook/web:test done
Duration: 5m17s (exit code 0)
```

### 7. Docker Compose stack (`web`, `gateway`, `auth-service`, `catalog-service`, `postgres`, `redis`) + `./scripts/wait-for-healthy.sh` — **PASS**

Note: Running 3 parallel service builds saturated Docker Desktop WSL2 once (returned HTTP 500 from `dockerDesktopLinuxEngine`); after user restarted Docker Desktop, sequential `docker compose build` + `COMPOSE_PROFILES=app ./scripts/dev.sh up && ./scripts/wait-for-healthy.sh` succeeded cleanly with all 6 containers healthy:

```text
cinebook-auth-service-1      Up (healthy)   4001/tcp
cinebook-catalog-service-1   Up (healthy)   4002/tcp
cinebook-gateway-1           Up (healthy)   0.0.0.0:8080->8080/tcp
cinebook-postgres-1          Up (healthy)   0.0.0.0:5434->5432/tcp
cinebook-redis-1             Up (healthy)   0.0.0.0:6380->6379/tcp
cinebook-web-1               Up (healthy)   0.0.0.0:3000->80/tcp
```

### 8. Browser end-to-end checks (headless Chrome via scratch `playwright-core`) — **PASS**

Note: The browser subagent could not attach because Chrome remote debugging was not enabled on the host, so verification and screenshots were executed with headless Chrome (`C:\Program Files\Google\Chrome\Application\chrome.exe`) via a temporary `playwright-core` install in the conversation scratch directory (repo untouched).

| Check | `http://localhost:5173` (Vite dev) | `http://localhost:3000` (Caddy prod) |
|---|---|---|
| Home lists movies | PASS (8 movies, `MONSOON PROTOCOL` first) | PASS (8 movies, `MONSOON PROTOCOL` first) |
| Search + empty state | PASS (`MONSOON` → 1 result; `zzznomatchmovie999` → empty state) | PASS (`MONSOON` → 1 result; `zzznomatchmovie999` → empty state) |
| Genre filter | PASS (`Action` → `/?genre=Action`, 1 movie) | PASS (`Action` → `/?genre=Action`, 1 movie) |
| City switch | PASS (`Bengaluru` → `Mumbai`) | PASS (`Bengaluru` → `Mumbai`) |
| Movie page tomorrow | PASS (7 date chips; `date=2026-12-21` → 10 show chips) | PASS (7 date chips; `date=2026-12-21` → 10 show chips) |
| Signup → reload → sign out | PASS (`DT` avatar persisted across reload, signed out cleanly) | PASS (`PT` avatar persisted across reload, signed out cleanly) |
| `/dev/gallery` | PASS (renders Gallery) | PASS (renders 404, gallery excluded) |
| Uncaught page errors | 0 | 0 |
| Expected anonymous network 401 | `401 /api/auth/refresh` (logged-out silent refresh check) | `401 /api/auth/refresh` (logged-out silent refresh check) |

### 9. Lighthouse desktop on `http://localhost:3000` — **PASS**

Initial run scored Performance **79** due to **CLS 0.484** (14 px vertical scrollbar appearing after load shifted centered `<main>` left). Added `scrollbar-gutter: stable;` to `html` in `global.css` and fixed header/hero/grid min-heights, rebuilt `web`, and re-ran Lighthouse standalone:

```text
performance:    99
accessibility:  100
best-practices: 96
FCP:            0.3 s
LCP:            0.8 s
CLS:            0.041
TBT:            0 ms
```

(The single Best Practices deduction is the expected `401` console log from `/api/auth/refresh` when visiting signed out.)

### 10. `COMPOSE_PROFILES=app ./scripts/dev.sh down` — **PASS**

All 6 containers and the `cinebook` network stopped and removed cleanly (volumes preserved).

## 5. Tests

| Package | Unit (passed / failed / skipped) | Integration (passed / failed / skipped) | Key tests |
|---|---:|---:|---|
| `@cinebook/config` | 4 / 0 / 0 | — | env schema validation |
| `@cinebook/logger` | 3 / 0 / 0 | — | redaction, child logger |
| `@cinebook/contracts` | 12 / 0 / 0 | — | common, auth, catalog schemas |
| `@cinebook/testing` | 1 / 0 / 0 | — | test helpers |
| `@cinebook/db` | 2 / 0 / 0 | 5 / 0 / 0 | pool, migrations, transactions |
| `@cinebook/redis` | 3 / 0 / 0 | 2 / 0 / 0 | Lua scripts, client wiring |
| `@cinebook/http` | 8 / 0 / 0 | — | error envelope, `parseJson`, request IDs |
| `@cinebook/auth-service` | 4 / 0 / 0 | 9 / 0 / 0 | ES256 JWKS, refresh rotation race, logout, idempotent seed |
| `@cinebook/gateway` | 8 / 0 / 0 | 8 / 0 / 0 | JWT guard, header stripping, RBAC, 429 rate limit, Redis fail-open |
| `@cinebook/catalog-service` | 5 / 0 / 0 | 13 / 0 / 0 | idempotent seed, 7-day non-overlap, `23P01` exclusion, cache MISS/HIT, ETag `304`, optimistic lock race, Redis fail-open, **Part 0 test #14 mid-day rollback** |
| `@cinebook/web` | 12 / 0 / 0 (9 files) | — | `Seat` a11y/toggle, `HoldTimer` skew/expire/red, `DotQR` dot modules, `ThemeToggle` persistence, single-flight `refresh`, `registry` duplicate/role filter, `HomePage` search debounce & empty state, `MoviePage` `?date=` refetch, `LoginPage` `INVALID_CREDENTIALS` / `429` retry-after / `?next=` redirect |

## 6. Deviations from the spec or phase file

1. **TMDB logo placeholder:** `apps/web/public/tmdb/tmdb-logo-placeholder.svg` is a clearly labeled placeholder (`TMDB (Placeholder)`) rather than the official downloaded TMDB SVG asset. Replace with the official logo asset before public launch.
2. **Production gallery stripping fix:** Moving `const GalleryPage = lazy(() => import('./GalleryPage'))` inside the `import.meta.env.DEV` branch in `apps/web/src/features/gallery/routes.tsx` was required so Vite/Rollup tree-shakes the chunk completely out of `dist/`.
3. **Vitest jsdom + Node 24 `undici` `AbortSignal` shim:** Added a small `WeakMap`-cached compatibility wrapper in `apps/web/src/test/setup.ts` because `jsdom` creates a cross-realm `AbortSignal` rejected by Node 24's `undici` `Request`/`fetch` (triggered by React Query `signal` and React Router 7 `startNavigation`).
4. **Placeholder repo URL on About page:** `AboutPage.tsx` uses `github.com/example/cinebook (placeholder URL)` since no remote repository URL is configured yet.
5. **Headless Chrome verification instead of browser subagent:** Because Chrome remote debugging was not active for the browser subagent, headless Chrome via scratch `playwright-core` was used for Acceptance 4, 6, and all 14 screenshots.
6. **Sequential Compose builds:** Built `web`, `gateway`, `auth-service`, `catalog-service` sequentially after parallel builds stalled Docker Desktop WSL2 once.
7. **Post-inspection visual/CLS polish:** Updated `tokens.css` (scoped `[data-theme]` so `GalleryPage` renders true dark/light side-by-side), `hash.ts` (added Murmur3 `fmix32` avalanche so UUIDv7 movie IDs scatter cleanly across the poster palette), `tmdb-logo-placeholder.svg` (widened `viewBox` from `240` to `280` to prevent right-edge clipping), `GalleryPage.tsx` (`overflow-x-auto` around `RaceGrid`), `Header.tsx` (`sm:h-[76px]`), `HomePage.tsx` (`1.3fr/0.7fr` hero grid so all 8 genre chips sit on one row at 1440 px + stable `min-h`), and `global.css` (`scrollbar-gutter: stable;` to eliminate horizontal CLS).

## 7. Requested changes to earlier phases

- **Duplicate showtime slots at identical minutes in seed generator:** On `movie-dark-1440.png`, `Orion Luxe Cinemas` displays two `6:08 PM` `2D` chips (generated on two different screens). Displaying `screenName` on show chips (or staggering generated screen start offsets in `catalog-service/src/shows/generator.ts`) would make multi-screen showtimes visually distinguishable. Not changed here to keep Part 0 strictly to the requested transaction fix.

## 8. Open questions / risks

- **Remaining CSS font payload:** `dist/assets/index-*.css` is `95.82 kB` (`43.11 kB` gzipped) because `@fontsource/*` imports include all Unicode subsets (`cyrillic`, `greek`, `vietnamese`, `latin-ext`, `latin`). Switching to `latin-*.css` imports in `main.tsx` could trim CSS size if desired later.
- **`qrcode` inside main entry chunk:** Because `src/design/components/index.ts` barrel-exports `DotQR`, Rollup currently keeps `qrcode` in `index-*.js` even though only `GalleryPage` (dev) and future Phase 06/07 ticket pages use it. Total Home initial JS is still **150.77 kB gzipped** (99 kB under budget), so this is harmless now, and importing `DotQR` directly rather than via the barrel can shrink `index-*.js` further if needed.
- **Residual Lighthouse CLS (`0.041`):** Coming from `footer.mt-16` shifting slightly when the real movie grid replaces the skeleton (`min-h-[820px]`). Well inside the "Good" (`≤ 0.1`) threshold and Performance is **99**.
- **Best Practices (`96`):** The initial anonymous `GET/POST /api/auth/refresh` returning `401` logs a console error in Chromium. Standard for HttpOnly-cookie silent refresh; could be avoided in future if auth-service exposes a `200 { authenticated: false }` or session-hint cookie.
- **Remaining nav links:** `My bookings`, `Live demo`, and `Admin` are intentionally omitted until their owning phases (05–09) add their feature `routes.tsx` modules.

## 9. How to run what this phase built

1. Ensure Docker Desktop is running and `.env` has free host ports (e.g. `POSTGRES_HOST_PORT=5434`, `REDIS_HOST_PORT=6380`, `WEB_HOST_PORT=3000` if default ports collide).
2. **Start full containerized stack (all 6 services):**
   ```bash
   # Git Bash
   COMPOSE_PROFILES=app ./scripts/dev.sh up && ./scripts/wait-for-healthy.sh
   ```
   Open `http://localhost:3000` (app), `http://localhost:3000/about`, `http://localhost:3000/login`.
   (`/dev/gallery` returns 404 in production.)
3. **Run frontend dev server with HMR (against Compose backend):**
   ```bash
   pnpm --filter @cinebook/web dev
   ```
   Open `http://localhost:5173` and `http://localhost:5173/dev/gallery`.
4. **Run checks and tests:**
   ```bash
   pnpm format:check
   pnpm check
   pnpm test:integration
   pnpm --filter @cinebook/web build
   ```
5. **Tear down:**
   ```bash
   COMPOSE_PROFILES=app ./scripts/dev.sh down
   ```

## 10. Visual differences vs. design

Compared `reports/phase-04-screens/*.png` directly against `docs/design/Home · dark.png`, `Home · light.png`, `Movie & showtimes · dark.png`, and `Sign in · dark.png`:

- **Header navigation items:** Design shows `Movies`, `My bookings`, `Live demo`, `Admin`. Phase 04 shows only `Movies` and `About` because the other routes do not exist until Phases 05–09 (per spec — no dead links).
- **Hero live pill:** Design shows `"2,184 people booking right now"`. Phase 04 intentionally shows static `"Seats update live"` (no fabricated live counts before Phase 08).
- **Hero sub-header / movie count line:** Design shows `"Data from TMDB · 8 movies"`. Phase 04 shows `"8 movies"` (since running on fallback seed data without a TMDB API token).
- **Search placeholder:** Design reads `"Search movies, theaters..."`; Phase 04 reads `"Search movies..."` matching the `/api/movies?q=` contract.
- **Genre chips:** Design shows 7 chips (`All`, `Action`, `Drama`, `Thriller`, `Comedy`, `Sci-fi`, `Animation`). Phase 04 shows 8 chips (`All`, `Action`, `Drama`, `Thriller`, `Comedy`, `Sci-Fi`, `Mystery`, `Romance`) matching the fallback catalog genres. After widening the hero left column (`1.3fr / 0.7fr`), all 8 sit cleanly on a single row at 1440 px.
- **ASCII film reel scale:** Our rendered reel on Home is slightly smaller and softer in glow than the large tilted reel in `docs/design/Home · dark.png`, though clearly recognizable and spinning cleanly.
- **Poster colors:** Our fallback catalog uses UUIDv7 IDs; after adding Murmur3 `fmix32` avalanche in `hash.ts`, posters span pink, cyan, blue, and green (design shows cyan, pink, amber, blue, coral, green, violet, yellow — exact per-movie assignment intentionally differs because it is hash-driven).
- **Poster metadata & ratings:** Design shows slightly different fallback movie runtimes/languages/ratings and `"★ 8.4 TMDB"` badge on the Movie page; Phase 04 renders real DB values (`★ 8.4`, `UA`, `2h 22m`, `Thriller · Sci-Fi`, `Hindi · English`).
- **Movie page trailer button:** Design shows `"Watch trailer"`. Hidden in Phase 04 when `trailerYoutubeKey` is `null` (fallback movies have no YouTube trailer key).
- **Movie page availability legend & show chip colors:** Design shows three states (`Plenty of seats`, `Filling fast`, `Sold out`) with green/amber/grey chips. Phase 04 intentionally shows only `"Plenty of seats"` and uniform green-outlined chips until live occupancy arrives in Phase 06.
- **Movie page theaters & duplicate slot times:** Real seeded Bengaluru theaters (`Indiranagar Pulse`, `Orion Luxe Cinemas`, `Whitefield Prism`) differ from the mock theater names in the design (`PVR Orion Mall`, etc.) and currently include two `6:08 PM` `2D` chips on different screens of `Orion Luxe Cinemas`.
- **Sign in page:** Matches layout closely. Minor differences: our card shows `"Back to movies"` instead of `"Forgot password?"` (no password reset flow in Phase 02), includes a password placeholder dot mask inside the field, and our ASCII cinema seat is slightly narrower/sharper in blue-cyan than the wider seat graphic in `docs/design/Sign in · dark.png`.
- **Footer:** Includes the required `"This product uses the TMDB API but is not endorsed or certified by TMDB."` disclaimer plus an `"About & credits"` link to `/about`.
