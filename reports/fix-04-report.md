# Fix 04 report

## 1. Summary

- **Single theme store (Item 1):** Added Zustand `useThemeStore` in `apps/web/src/lib/theme.ts` initialized from `<html data-theme>` (applied by the inline `index.html` script before React mounts). Wired `ThemeToggle` and `LoginPage` to it so dark mode always shows the Sun icon (`"Switch to light theme"`) and light mode always shows the Moon icon (`"Switch to dark theme"`).
- **Cutout `PixelCheck` (Item 2):** Replaced `PixelCheck` with the exact 9×9 solid green dot circle cutout map from `fix-04.md` (scalable via `size` prop, default 6 px dots / 2 px gap / 1 px radius, transparent cutout, `cb-animate-pop`, `role="img"`, `aria-label`).
- **Color reset & date strip (Item 3):** Added `button, a, input, select, textarea { color: inherit; }` inside `@layer base` in `global.css` and explicit `text-btn-ink` / `text-text` / `text-muted` tokens on `MoviePage` date strip buttons and digits.
- **Phone movie grid (Item 4) & showtime screen names (Item 5):** Switched `<640 px` movie grid to 2 columns (`grid-cols-[repeat(2,minmax(150px,1fr))]`), 2:3 mobile poster aspect, smaller mobile rating badge, fluid `clamp` title plate (2 lines max), and wrapping meta row. Added `slot.screenName` alongside `slot.format` (`2D · Audi 2`, `2D · Screen 3`, etc.) on `MoviePage` showtime chips while keeping `min-h-[54px]`.
- **Bundle & font optimizations (Items 6 & 7):** Switched `@fontsource` imports to Latin subsets only (`index.css`: `95.82 kB` → `46.85 kB` raw; `43.11 kB` → `16.61 kB` gzipped). Removed `DotQR`, `RaceGrid`, and `DotBarChart` from the design barrel (`index.ts`) and imported them directly in `GalleryPage`, removing `qrcode` from `dist/` (`NO_QRCODE_IN_DIST`) and shrinking `index-*.js` (`260.47 kB` → `234.91 kB` raw; `84.22 kB` → `74.04 kB` gzipped).
- **Theme-aware poster hues (Item 8) & no placeholders (Item 9):** Defined `--poster-1` … `--poster-8` under `[data-theme='dark']` and `[data-theme='light']` and removed the `MutationObserver` from `DotPoster` so nested theme panels always render matching poster colors. Deleted `tmdb-logo-placeholder.svg`, referenced `/tmdb/tmdb-logo.svg` with a clean dot-style `TMDB` badge fallback on error, and gated the About `"Source code"` link behind `VITE_REPO_URL` (documented in `apps/web/.env.example`).

## 2. Files created

Edited:

- `apps/web/src/lib/theme.ts`
- `apps/web/src/app/layout/ThemeToggle.tsx`
- `apps/web/src/app/layout/ThemeToggle.test.tsx`
- `apps/web/src/design/components/PixelCheck.tsx`
- `apps/web/src/design/components/DotPoster.tsx`
- `apps/web/src/design/components/index.ts`
- `apps/web/src/design/global.css`
- `apps/web/src/design/tokens.css`
- `apps/web/src/lib/hash.ts`
- `apps/web/src/main.tsx`
- `apps/web/src/features/about/AboutPage.tsx`
- `apps/web/src/features/auth/LoginPage.tsx`
- `apps/web/src/features/gallery/GalleryPage.tsx`
- `apps/web/src/features/home/HomePage.tsx`
- `apps/web/src/features/movie/MoviePage.tsx`

Created:

- `apps/web/.env.example`
- `apps/web/src/design/components/PixelCheck.test.tsx`
- `reports/fix-04-report.md`
- `reports/fix-04-screens/about-dark-1440.png`
- `reports/fix-04-screens/gallery-dark-1440.png`
- `reports/fix-04-screens/gallery-light-1440.png`
- `reports/fix-04-screens/home-dark-1440.png`
- `reports/fix-04-screens/home-dark-390.png`
- `reports/fix-04-screens/home-light-1440.png`
- `reports/fix-04-screens/movie-dark-1440.png`
- `reports/fix-04-screens/movie-dark-390.png`
- `reports/fix-04-screens/movie-light-1440.png`

Deleted:

- `apps/web/public/tmdb/tmdb-logo-placeholder.svg`

## 3. Files outside my ownership that I touched

None. Every file edited, created, or deleted by this fix is under `/apps/web/**`, `/reports/fix-04-report.md`, or `/reports/fix-04-screens/**`.

### `git status --porcelain` (before writing this report)

```text
 D apps/web/public/tmdb/tmdb-logo-placeholder.svg
 M apps/web/src/app/layout/ThemeToggle.test.tsx
 M apps/web/src/app/layout/ThemeToggle.tsx
 M apps/web/src/design/components/DotPoster.tsx
 M apps/web/src/design/components/PixelCheck.tsx
 M apps/web/src/design/components/index.ts
 M apps/web/src/design/global.css
 M apps/web/src/design/tokens.css
 M apps/web/src/features/about/AboutPage.tsx
 M apps/web/src/features/auth/LoginPage.tsx
 M apps/web/src/features/gallery/GalleryPage.tsx
 M apps/web/src/features/home/HomePage.tsx
 M apps/web/src/features/movie/MoviePage.tsx
 M apps/web/src/lib/hash.ts
 M apps/web/src/lib/theme.ts
 M apps/web/src/main.tsx
 M apps/web/tsconfig.tsbuildinfo
 M docs/spec/00-project-spec.md
?? apps/web/.env.example
?? apps/web/src/design/components/PixelCheck.test.tsx
?? docs/phases/fix-04.md
?? docs/phases/phase-05.md
?? reports/fix-04-screens/
```

(Note: `docs/spec/00-project-spec.md`, `docs/phases/fix-04.md`, and `docs/phases/phase-05.md` were pre-existing uncommitted changes from the human before this fix started and were not modified.)

## 4. Commands run and results

### 1. `pnpm format:check` — **PASS**

```text
Checking formatting...
All matched files use Prettier code style!
```

### 2. `pnpm check` — **PASS**

```text
lint:      11 successful, 11 total
typecheck: 18 successful, 18 total
test:      19 successful, 19 total (@cinebook/web: 10 files, 14 tests passed)
Time:      10.783s
```

### 3. `pnpm --filter @cinebook/web build` — **PASS**

| Asset | Raw | Gzipped |
|---|---:|---:|
| `dist/index.html` | 1.26 kB | 0.58 kB |
| `dist/assets/doto-latin-700-normal-B677g5ff.woff` | 5.46 kB | — |
| `dist/assets/doto-latin-900-normal-D1bF_x6I.woff` | 5.46 kB | — |
| `dist/assets/jetbrains-mono-latin-400-normal-V6pRDFza.woff2` | 21.17 kB | — |
| `dist/assets/jetbrains-mono-latin-600-normal-C8RAYTDA.woff2` | 21.86 kB | — |
| `dist/assets/inter-latin-400-normal-C38fXH4l.woff2` | 23.66 kB | — |
| `dist/assets/inter-latin-500-normal-Cerq10X2.woff2` | 24.27 kB | — |
| `dist/assets/inter-latin-700-normal-Yt3aPRUw.woff2` | 24.36 kB | — |
| `dist/assets/inter-latin-600-normal-LgqL8muc.woff2` | 24.45 kB | — |
| `dist/assets/jetbrains-mono-latin-400-normal-6-qcROiO.woff` | 27.50 kB | — |
| `dist/assets/jetbrains-mono-latin-600-normal-BfsvjouI.woff` | 28.18 kB | — |
| `dist/assets/inter-latin-400-normal-CyCys3Eg.woff` | 30.70 kB | — |
| `dist/assets/inter-latin-600-normal-CiBQ2DWP.woff` | 31.26 kB | — |
| `dist/assets/inter-latin-500-normal-BL9OpVg8.woff` | 31.28 kB | — |
| `dist/assets/inter-latin-700-normal-BLAVimhd.woff` | 31.32 kB | — |
| `dist/assets/index-B0e0uDZ2.css` | 46.85 kB | 16.61 kB |
| `dist/assets/motion-CFTwa4Jf.js` | 0.15 kB | 0.15 kB |
| `dist/assets/Card-BPccxSJk.js` | 0.32 kB | 0.26 kB |
| `dist/assets/AsciiArt-CuIys2zP.js` | 1.99 kB | 1.12 kB |
| `dist/assets/AboutPage-CnHgJMLd.js` | 2.77 kB | 1.17 kB |
| `dist/assets/LoginPage-CR-sk6NW.js` | 5.74 kB | 2.34 kB |
| `dist/assets/city-Cc32KKZJ.js` | 7.64 kB | 3.14 kB |
| `dist/assets/MoviePage-Mz3ZSotO.js` | 7.87 kB | 3.13 kB |
| `dist/assets/HomePage-D6zkfiXM.js` | 8.33 kB | 3.37 kB |
| `dist/assets/query-qDmPNvxq.js` | 89.45 kB | 22.98 kB |
| `dist/assets/react-B_nOr16C.js` | 105.59 kB | 35.63 kB |
| `dist/assets/index-DZii195t.js` | 234.91 kB | 74.04 kB |

- **Item 6 before / after (CSS):** `95.82 kB` (`43.11 kB` gzip) → **`46.85 kB` (`16.61 kB` gzip)** (−51.1% raw / −61.5% gzipped; 14 Latin font files instead of ~68 multi-script files).
- **Item 7 before / after (main JS chunk `index-*.js`):** `260.47 kB` (`84.22 kB` gzip) → **`234.91 kB` (`74.04 kB` gzip)** (−25.56 kB raw / −10.18 kB gzipped).
- **Initial JS for Home route:** `74.04 + 35.63 + 22.98 + 3.14 + 3.37 + 1.12 + 0.15` = **`140.43 kB` gzipped**.
- **`qrcode` check** (`Select-String -Path apps\web\dist\assets\*.js -Pattern "qrcode|QRCode|toDataURL|findFinderPattern"`): **`NO_QRCODE_IN_DIST`**.

### 4. Compose rebuild (`web`) + `./scripts/wait-for-healthy.sh` — **PASS**

All 6 containers healthy (`auth-service`, `catalog-service`, `gateway`, `postgres`, `redis`, `web` on `:3000`).

### 5. Lighthouse desktop on `http://localhost:3000` — **PASS**

```text
performance:    100
accessibility:  100
best-practices: 96
FCP:            0.3 s
LCP:            0.7 s
CLS:            0.038
TBT:            0 ms
```

### 6. Screenshots captured in `reports/fix-04-screens/` — **PASS**

Verified theme toggle DOM state programmatically on every page and visually inspected all 9 PNGs:

| Screenshot | Theme / Viewport | Toggle Icon & Label | Items Proven |
|---|---|---|---|
| `home-dark-1440.png` | dark · 1440 px | Sun · `"Switch to light theme"` | 1, 6, 7, 8 |
| `home-light-1440.png` | light · 1440 px | Moon · `"Switch to dark theme"` | 1, 6, 8 |
| `home-dark-390.png` | dark · 390 px | Sun · `"Switch to light theme"` | 1, 4 (2-col grid, 2:3 ratio, `"THE LAST PROJECTIONIST"` in 2 lines, clean meta wrap) |
| `movie-dark-1440.png` | dark · 1440 px | Sun · `"Switch to light theme"` | 1, 3 (crisp white/dark Doto digits), 5 (`2D · Audi 2`, `2D · Audi 4`, `2D · Screen 3`) |
| `movie-light-1440.png` | light · 1440 px | Moon · `"Switch to dark theme"` | 1, 3, 5, 8 |
| `movie-dark-390.png` | dark · 390 px | Sun · `"Switch to light theme"` | 1, 3, 5 (chips ≥ 44 px, clean wrap) |
| `about-dark-1440.png` | dark · 1440 px | Sun · `"Switch to light theme"` | 1, 9 (clean `TMDB` dot badge on missing SVG, no placeholder URL/text, disclaimer preserved) |
| `gallery-dark-1440.png` | dark · 1440 px | Sun · `"Switch to light theme"` | 1, 2 (solid green cutout circle `PixelCheck`), 8 (light panel uses light poster vars) |
| `gallery-light-1440.png` | light · 1440 px | Moon · `"Switch to dark theme"` | 1, 2, 8 (dark panel uses dark poster vars) |

### 7. `COMPOSE_PROFILES=app ./scripts/dev.sh down` — **PASS**

All 6 containers and the `cinebook` network stopped and removed cleanly (volumes preserved).

## 5. Tests

| Package | Unit (passed / failed / skipped) | Key new/updated tests |
|---|---:|---|
| `@cinebook/web` | 14 / 0 / 0 (10 files) | `ThemeToggle.test.tsx` (3 tests: OS fallback when unset, dark=sun / light=moon across two routes via `MemoryRouter`, init from `<html data-theme>` overriding OS preference); `PixelCheck.test.tsx` (verifies exact 9×9 map count: **57** green dots and **24** transparent cells) |
| All other 10 packages | all passed (cached) | unchanged from Phase 04 (`pnpm check`: 19/19 tasks passed) |

## 6. Deviations from the spec or phase file

1. **`PixelCheck` dot count (`57` vs `55`):** The prompt text asked for a test counting "55 green dots from the map above", but programmatically counting `#` characters in the exact 9×9 map printed in `docs/phases/fix-04.md` yields **57** green dots (`5 + 7 + 9 + 8 + 6 + 5 + 5 + 7 + 5 = 57`) and **24** `.` transparent cells (`81` total). Used the exact 9×9 map verbatim and asserted `57` in `PixelCheck.test.tsx`.
2. **Headless Chrome instead of browser subagent:** Used headless Chrome via scratch `playwright-core` (same as Phase 04) because Chrome remote debugging is not active on the host.

## 7. Requested changes to earlier phases

None.

## 8. Open questions / risks

- **`/tmdb/tmdb-logo.svg` asset:** `AboutPage` gracefully renders a clean dot-style `TMDB` badge when `/tmdb/tmdb-logo.svg` is absent. Drop in the official TMDB SVG file at `apps/web/public/tmdb/tmdb-logo.svg` when accessible (no code change needed).
- **Best Practices (`96`):** Only deduction remains the expected anonymous `401 /api/auth/refresh` on initial signed-out page load.

## 9. How to run what this phase built

```bash
pnpm format:check
pnpm check
pnpm --filter @cinebook/web build

# Git Bash — full stack (all 6 services)
COMPOSE_PROFILES=app ./scripts/dev.sh up && ./scripts/wait-for-healthy.sh
# Visit http://localhost:3000, /about, and http://localhost:5173/dev/gallery (via pnpm --filter @cinebook/web dev)

# Tear down
COMPOSE_PROFILES=app ./scripts/dev.sh down
```
