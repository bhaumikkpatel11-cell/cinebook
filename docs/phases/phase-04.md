# Phase 04 — Frontend foundation: design system, app shell, Home, Movie, Sign in

> Read `docs/spec/00-project-spec.md` fully first, especially **section 10 (Design system)**.
> The approved screens are in `docs/design/` (HTML + PNG). **Match them closely.**
> Open the exported HTML files to read exact colors, sizes, spacing, radii and
> animation timings instead of guessing from the PNGs.

## Goal
1. A Vite + React app with the dot-matrix **design system** built as reusable components,
   including the signature pieces later phases will use (`Seat`, `HoldTimer`, `DotQR`, …).
2. App shell (header, footer, theme toggle) with a **file-based feature registry**, so
   later phases add pages by adding a folder, never by editing this phase's files.
3. Real, working pages wired to the backend: **Home**, **Movie & showtimes**,
   **Sign in / Create account**, **About & credits**, **404**, plus a dev-only
   **component gallery**.
4. Auth on the client: access token in memory, silent refresh, single-flight retry on 401.
5. A production container (static build served by Caddy, proxying `/api` to the gateway).
6. Part 0: one small reliability fix in the catalog show generator.

## Files this phase OWNS
```
/apps/web/**
/infra/compose/30-web.yml
/docs/adr/0005-frontend-token-storage.md
/reports/phase-04-report.md
/reports/phase-04-screens/**            (screenshots for review)
/pnpm-lock.yaml                         (through pnpm only)
```
### Part 0 grants (only these, only as described)
```
/services/catalog-service/src/shows/generator.ts   (+ its tests)
/services/catalog-service/tests/catalog.integration.test.ts   (add one test)
```

---

## Part 0 — Show generator: no half-filled days
In the Phase 03 report, the dev server restarted in the middle of show generation.
Because the generator skips any (screen, day) that already has shows, a run killed
halfway leaves that day **partly filled forever**. Fix: insert each (screen, day)'s
slots inside **one transaction**, so a day is either fully generated or not at all.
Keep skipping slots that hit `23P01` (use a savepoint per insert so one conflict doesn't
abort the transaction). Add an integration test: make the 3rd insert of a day throw →
that day has 0 shows; rerun → the day is complete.

---

## Part A — Stack and setup (`apps/web`)
- Package `@cinebook/web`, Vite 6+, React 19, TypeScript strict, ESM.
- Approved libraries (no others without justification in the report):
  `react-router` 7 (data router: `createBrowserRouter`), `@tanstack/react-query` 5,
  `zustand`, `tailwindcss` 4 (`@tailwindcss/vite`), `motion` (`motion/react`),
  `lucide-react`, `qrcode`, `@fontsource/doto`, `@fontsource/inter`,
  `@fontsource/jetbrains-mono`, `zod` (same major as the workspace),
  `@cinebook/contracts` (workspace).
  Dev: `vitest`, `@testing-library/react`, `@testing-library/user-event`, `jsdom`, `msw`.
- `vite.config.ts`: dev server on 5173, `server.proxy` sends `/api` → `http://localhost:8080`
  (and `/socket.io` with `ws: true` for Phase 8), so the browser sees one origin and the
  `cb_refresh` cookie on `/api/auth` just works. Build target `es2022`. Path alias `@/` → `src/`.
- Scripts: `dev`, `build` (`tsc -b && vite build`), `preview`, `lint`, `typecheck`, `test`.
  It must join the existing Turborepo tasks automatically.

### Folder structure
```
apps/web/src/
├── main.tsx
├── app/            App.tsx, providers.tsx, router.tsx, registry.ts,
│                   layout/ (AppShell, Header, Footer, ThemeToggle, NavLinks), errors/
├── design/         tokens.css, global.css, motion.ts, components/ (one file per component + index.ts)
├── lib/            api/ (client.ts, errors.ts, queryClient.ts), auth/ (store, refresh, guards),
│                   city.ts, format.ts (₹, dates in Asia/Kolkata), ascii.ts, hash.ts
├── features/       home/ movie/ auth/ about/ gallery/   ← each has routes.tsx
└── test/           setup.ts, msw handlers, render helpers
```

### Feature registry (the extension point for every later frontend phase)
- Each `src/features/<name>/routes.tsx` exports:
  ```ts
  export const routes: RouteObject[];                 // lazy-loaded page components
  export const nav?: { label: string; to: string; order: number; auth?: 'user' | 'admin' }[];
  export const layout?: 'shell' | 'bare';             // 'bare' = no header/footer (e.g. admin later)
  ```
- `app/registry.ts` collects them with `import.meta.glob('../features/*/routes.tsx', { eager: true })`,
  validates there are no duplicate paths (throws in dev), sorts nav by `order`, and filters nav
  by auth state and role.
- Later phases add `features/seats`, `features/checkout`, `features/bookings`, `features/admin`
  and `features/demo` **only by adding folders**. Header links appear automatically.

---

## Part B — Design system (`src/design`)
### Tokens and theme
- `tokens.css`: every color token from spec section 10 as CSS variables under
  `:root[data-theme='dark']` and `:root[data-theme='light']`, mapped into Tailwind 4 with
  `@theme` (so `bg-surface`, `text-muted`, `border-line` and the rest work), plus radii,
  the dot-grid background utility, and font families (`font-dot`, `font-sans`, `font-mono`).
- Theme: `light` / `dark` / follow the OS when unset; stored in localStorage (`cb-theme`);
  applied by a tiny inline script in `index.html` **before paint**, so there is no flash of
  the wrong theme. `ThemeToggle` is a 44 px round button with a moon/sun icon and an `aria-label`.
- Fonts are self-hosted via `@fontsource` (Doto 700/900, Inter 400/500/600/700,
  JetBrains Mono 400/600), with `font-display: swap`.
- Motion: wrap the app in `<MotionConfig reducedMotion="user">`; CSS keyframes (`pulse`,
  `blink`, `spin`) also stop under `prefers-reduced-motion: reduce`.

### Components (all typed, all keyboard-accessible, each with a short test where it has logic)
| Component | Notes |
|---|---|
| `Button` | variants `primary` (btn/btnInk), `accent` (green), `ghost`, `outline`; sizes md (44 px) / lg (52–56 px); `asChild`-style support for router `Link` |
| `Pill` / `Chip` | selectable (`aria-pressed`), used for genres, days and tabs |
| `Card` | surface + line border + 22–32 px radius |
| `Input`, `Field` | label + error text, `aria-invalid`, `aria-describedby` |
| `DotHeading` | Doto 900 uppercase; `as` prop for h1–h3 |
| `DotPoster` | dot pattern in a hue picked deterministically from the movie id (8-color palette from the design), title plate at the bottom; shows the real TMDB poster when `posterUrl` exists and falls back to dots on error |
| `AsciiArt` | `variant: 'reel' | 'seat'`, generated by `lib/ascii.ts` (port the algorithms from the design HTML), JetBrains Mono, cyan glow; the reel spins (40 s) |
| `Seat` | states `available`, `selected`, `held`, `sold`, `blocked`; exact sizes/radii/patterns from the design; `selected` plays the **jelly** animation with Motion keyframes (550 ms; scale 1 → [1.25, .78] → [.82, 1.18] → [1.1, .92] → 1); `held` pulses; real `<button>` with `aria-label` ("Seat F7, ₹320, available") and `aria-pressed`; `sold`/`held` are disabled |
| `SeatLegend` | the 4-item legend |
| `HoldTimer` | props `expiresAt` (ISO) and `serverNow` (ISO, for clock skew); Doto digits + 30-dot bar; turns red under 60 s; `onExpire` callback; `aria-live="polite"` announcement once a minute and at 60 s |
| `PixelCheck` | 9×9 dot check mark with the **pop** animation |
| `DotQR` | uses `qrcode` (`QRCode.create(text).modules`) and draws every module as a dot in SVG, keeping the 3 finder squares solid, so it **still scans**; quiet zone included |
| `DotBarChart` | columns of dots, color thresholds (cyan → amber → red), `aria-label` summary |
| `RaceGrid` | N dots (up to 1,000) with states `idle`, `success`, `rejected`; uses CSS grid and **does not** create 1,000 Motion components (plain elements + CSS) |
| `StatusBadge` | CONFIRMED / CANCELLED / EXPIRED / PENDING / FAILED outlined pills |
| `Skeleton`, `Spinner`, `EmptyState`, `ErrorState` | loading and error UI in the dot style |
| `Toast` | small toast system (Zustand store + `aria-live` region) |
| `Modal` | accessible dialog (focus trap, Esc closes, returns focus), used for the trailer |

### Gallery (`features/gallery`, route `/dev/gallery`, **dev builds only**)
Every component in every state, in both themes side by side, so they can be compared
with `docs/design`. Not included in production builds (check with `import.meta.env.DEV`).

---

## Part C — Data and auth on the client (`src/lib`)
- **API client** (`lib/api/client.ts`): `fetch` wrapper with base `/api`, JSON, sends
  `credentials: 'include'`, adds `Authorization: Bearer <access token>` when present,
  creates an `x-request-id` per call, parses the spec error shape into an `ApiError`
  (`status`, `code`, `message`, `details`), and validates responses with the Zod schemas
  from `@cinebook/contracts` (throws a clear error on contract mismatch).
- **Auth store** (Zustand, memory only): `user`, `accessToken`, `expiresAt`, `status`
  (`unknown` | `authenticated` | `anonymous`). **Never** put the access token in
  localStorage or sessionStorage (explain why in ADR 0005).
- **Silent session restore:** on app start call `POST /api/auth/refresh`; success →
  authenticated, 401 → anonymous. Render the shell immediately; only guarded routes wait.
- **401 handling:** on a 401 from any call (except the auth endpoints themselves), refresh
  **once** with single-flight (concurrent 401s share one refresh promise), then retry the
  original request once; if the refresh fails → clear the session and send the user to
  `/login?next=<current path>`.
- **Proactive refresh** 60 s before `expiresAt` while the tab is visible.
- **Guards:** `<RequireAuth>` and `<RequireRole role="ADMIN">` route wrappers for later phases.
- **City:** selected city in a small store, persisted to localStorage (`cb-city`) and
  mirrored in the URL `?city=` on Home; default `bengaluru`.
- **TanStack Query** defaults: `staleTime` 60 s for catalog data, retries only for
  network errors and 5xx (never for 4xx), query keys exported per feature.

---

## Part D — Pages
### Header and footer (`app/layout`)
As in the design: dot-grid CINEBOOK logo (links home), nav links from the registry,
`ThemeToggle`, and "Sign in" (anonymous) or an avatar menu with the user's initials,
"My bookings" (once that feature exists) and "Sign out". The header wraps on narrow
screens. The footer shows: "This product uses the TMDB API but is not endorsed or certified
by TMDB." and links to About.

### Home (`/`) — match `docs/design` Home
- Hero: "NOW SHOWING" Doto heading, intro copy, search input (debounced 300 ms, sets `?q=`),
  city button (opens a small city picker fed by `/api/cities`), genre chips (`?genre=`),
  and the spinning ASCII reel on the right (hidden below 900 px wide).
- The design's "2,184 people booking right now" badge used an invented number. **Do not
  invent numbers**: show a static badge "Seats update live" with the blinking dot instead.
- "IN CINEMAS THIS WEEK" grid: `useInfiniteQuery` over `/api/movies?city&genre&q` with
  cursor paging, loading more via an IntersectionObserver sentinel; cards use `DotPoster`
  (or the TMDB poster), rating badge, genre · runtime, language; the **rise** animation
  with a 70 ms stagger on first load only.
- Empty state for no results; error state with a retry button; skeleton cards while loading.

### Movie & showtimes (`/movies/:id`) — match `docs/design` Movie
- Poster, meta pills (rating, certification, runtime, genres, languages), title, overview,
  "Book tickets" (scrolls to the shows section), "Watch trailer" (opens `Modal` with a
  `youtube-nocookie.com` embed; hidden if there is no trailer key).
- Date strip of the next 7 days (Asia/Kolkata), selected day in `?date=`.
- Theater list from `/api/movies/:id/shows?city&date`; each show is a chip linking to
  `/shows/:showId/seats` (that page arrives in Phase 6; until then it shows the 404 page).
  Availability colors are not available yet: render every chip in the "plenty of seats"
  style and keep the legend's other two states out until booking data exists.
- Changing the city in the header refetches the shows.

### Sign in / Create account (`/login`, `layout: 'bare'`) — match `docs/design` Sign in
- Left: logo, ASCII seat, "YOUR SEAT IS WAITING." Right: card with Sign in / Create account
  tabs, fields validated with the contracts' `LoginBody` / `SignupBody`, server errors shown
  inline (`INVALID_CREDENTIALS`, `EMAIL_TAKEN`, 429 with "try again in N seconds" from
  `Retry-After`), then redirect to `?next=` or `/`.
- The demo-account hint card shows `demo@cinebook.dev` and says the password is in the README.
  Never print a password in the UI.

### About & credits (`/about`)
What CineBook is, a short "how it works" (hold → pay → ticket), TMDB attribution with the
official TMDB logo (download an approved logo from TMDB's brand page into
`apps/web/public/tmdb/`; if you cannot download it, leave a clearly marked placeholder and
say so in the report), and links to the GitHub repo (placeholder URL).

### 404 and error boundary
A dot-style 404 page, plus a router error boundary that shows `ErrorState` with the
request id when an `ApiError` caused it.

---

## Part E — Container (`apps/web/Dockerfile`, `apps/web/Caddyfile`, `infra/compose/30-web.yml`)
- Multi-stage: build with pnpm (same pattern as the services, respecting `.dockerignore`),
  then `caddy:2-alpine` serving `dist/` with SPA fallback (`try_files {path} /index.html`),
  long-cache headers for hashed assets, `no-cache` for `index.html`, gzip + zstd, and
  `reverse_proxy /api/* gateway:8080` (plus `/socket.io/*` for later).
- `30-web.yml`: service `web` under `profiles: ["app"]`, publishes `${WEB_HOST_PORT:-3000}:80`,
  `depends_on` gateway healthy. Must build for amd64 and arm64.

---

## Part F — Tests (Vitest + Testing Library + MSW)
1. `Seat`: correct `aria-label`/`aria-pressed` per state; sold and held are disabled; clicking an available seat calls `onToggle`.
2. `HoldTimer` (fake timers): counts down using `serverNow` skew correction; turns red under 60 s; calls `onExpire` exactly once at 0.
3. `DotQR`: produces dot elements equal to the number of dark modules from `qrcode` for a known string.
4. Theme: toggle switches `data-theme` and persists; first render follows the OS when unset.
5. Auth: two concurrent 401 responses trigger **exactly one** refresh call and both requests are retried; a failed refresh clears the session and redirects to `/login?next=…`.
6. Registry: duplicate route paths throw in dev; nav filtered by role.
7. Home: renders movies from MSW; typing in search updates `?q=` after the debounce and refetches; empty state appears for no results.
8. Movie page: changing the date chip updates `?date=` and refetches shows.
9. Login: `INVALID_CREDENTIALS` shown inline; 429 shows the retry seconds; success redirects to `next`.

---

## Part G — Visual review
With the real backend running (Compose, fallback movies), take screenshots of **Home, Movie,
Sign in, About, 404 and the Gallery**, each in **dark and light** at 1440 px wide, plus Home and
Movie at 390 px wide (phone). Save them in `reports/phase-04-screens/` and, for each, compare
with the matching `docs/design` PNG and list visible differences in the report (even small ones).

---

## Part H — ADR
`0005-frontend-token-storage.md`: access token in memory + httpOnly refresh cookie vs.
localStorage (XSS risk), how silent refresh and single-flight retry work, and the CSRF
reasoning (`SameSite=Lax`, cookie path `/api/auth`, JSON-only endpoints).

---

## Acceptance criteria (run every one; paste results in the report)
1. Part 0: catalog-service unit + integration tests pass, including the new rollback test.
2. `pnpm format:check`, `pnpm check`, `pnpm test:integration` pass for the whole repo.
3. `pnpm --filter @cinebook/web build` succeeds; paste the bundle size table. Initial JS for
   the Home route should be **under 250 kB gzipped** (say if it isn't and why).
4. Local dev: backend via Compose (`COMPOSE_PROFILES=app ./scripts/dev.sh up`), then
   `pnpm --filter @cinebook/web dev`. In the browser: Home lists movies, search and genre
   filter work, city switch works, a movie page shows theaters and times for tomorrow,
   sign-up → signed in (avatar shows) → reload the page → **still signed in** (silent refresh)
   → sign out.
5. `docker buildx build --platform linux/amd64,linux/arm64 -f apps/web/Dockerfile .` succeeds.
6. `COMPOSE_PROFILES=app ./scripts/dev.sh up --build && ./scripts/wait-for-healthy.sh` → all
   containers healthy; `http://localhost:3000` serves the app and check 4 works there too.
7. Lighthouse (Chrome DevTools or the `lighthouse` CLI) on the containerized Home page,
   desktop: paste Performance, Accessibility, Best Practices scores (target ≥ 90 each).
8. Screenshots saved and compared (Part G).
9. `./scripts/dev.sh down`; `git status --porcelain` shows only owned or granted files.

## Report
Write `reports/phase-04-report.md` using the spec's section 12 template, plus a section
**"10. Visual differences vs. design"** listing what still differs on each page.
