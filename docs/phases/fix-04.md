# Fix 04 — Frontend polish after the Phase 04 review

> Read `docs/spec/00-project-spec.md` (section 10, design system) first.
> This fix only touches the frontend. It does not overlap with Phase 05, so it can run
> before or after it.

## Files this fix may edit or create
```
/apps/web/**                          (Phase 04 files, granted for the items below only)
/reports/fix-04-report.md
/reports/fix-04-screens/**
/pnpm-lock.yaml                       (through pnpm only)
```
Do not touch any backend service, package or compose file.

---

## Items

### 1. Theme toggle icon is inconsistent
In the Phase 04 screenshots the dark theme showed a **moon** on Home but a **sun** on About,
Movie and 404. The icon must always come from the *current* theme in the store (not from a
value read before the theme script ran or from the OS setting):
- dark theme → **sun** icon, `aria-label="Switch to light theme"`
- light theme → **moon** icon, `aria-label="Switch to dark theme"`
Fix the source of truth (one theme store, initialised from the value the inline `index.html`
script already applied to `<html data-theme>`). Add a test that renders the toggle in both themes
and on two different routes and checks the icon and label.

### 2. `PixelCheck` does not match the design
It renders a faint 9×9 grid with a few green dots. The design is a **solid green dot circle with the
check mark cut out**. Use exactly this 9×9 map (`#` = green dot, `.` = no dot, fully transparent):
```
..#####..
.#######.
#########
#######.#
#.####..#
#..##..##
##....###
.###.####
..#####..
```
Dots 6 px with a 2 px gap (scalable through a `size` prop), the `green` token, radius 1 px, the
**pop** animation (scale .4 → 1.12 → 1, 600 ms), `role="img"` with an `aria-label`.

### 3. Bluish digits on the Movie page date strip
The day numbers (Doto) render bluish instead of the text color. Unselected → `text` token;
selected → `btnInk` on the `btn` background. Then **audit the whole app**: no text anywhere may
fall back to a browser default color (check `button`, `a`, `input`, `select` resets in `global.css`).

### 4. Phone layout for the movie grid
At 390 px every poster fills the full width, making the page very long.
- Below 640 px: **2 columns** (`minmax(150px, 1fr)`), poster aspect 2 : 3.
- The poster title plate uses a fluid font size (`clamp`) so long titles like
  "THE LAST PROJECTIONIST" fit in at most 2 lines; the rating badge gets smaller on phones.
- Card meta (genre · runtime / language) wraps cleanly instead of overflowing.

### 5. Show the screen on showtime chips
Two chips with the same time in one theater (on different screens) look identical. Show the screen
name under the time together with the format, e.g. `2D · Screen 3` (the catalog already returns
`screenName`). Keep chip sizes consistent and the 44 px touch target.

### 6. Fonts: Latin subsets only
Import only the Latin subsets (for example `@fontsource/doto/latin-700.css`,
`@fontsource/doto/latin-900.css`, `@fontsource/inter/latin-400.css`, …) instead of all subsets.
Report the CSS size before and after.

### 7. Keep `qrcode` out of the main bundle
`DotQR` is re-exported from the design barrel, so `qrcode` ends up in the main chunk. Make
heavier components (`DotQR`, `RaceGrid`, `DotBarChart`) importable directly from their own files and
make sure nothing on the Home route pulls in `qrcode`. Report the main chunk size before and after.

### 8. Poster colors must follow the nearest theme
In the gallery, the dark panel on the light page used light-theme poster colors (and vice versa).
Define the 8 poster hues as CSS variables per theme (`--poster-1` … `--poster-8` under each
`[data-theme]`) and have `DotPoster` pick a variable index from the movie-id hash instead of a hex
value, so a poster always matches the theme of the section it sits in.

### 9. No visible placeholders
Recruiters must never see the word "placeholder".
- **TMDB logo:** the TMDB website is blocked by some Indian internet providers, so the official logo
  may not be available yet. Reference `/tmdb/tmdb-logo.svg`; if that file is missing or fails to load,
  render a clean text badge reading `TMDB` (dot-style, no "(Placeholder)"). Delete
  `tmdb-logo-placeholder.svg`. Keep the required sentence "This product uses the TMDB API but is not
  endorsed or certified by TMDB."
- **GitHub link on About:** read it from `import.meta.env.VITE_REPO_URL`; if it isn't set, hide the
  "Source code" line entirely. Document the variable in `apps/web/.env.example` (create it).

---

## Acceptance criteria (paste results in the report)
1. `pnpm format:check` and `pnpm check` pass (web tests include the new theme-toggle test and a
   `PixelCheck` test that counts exactly 55 green dots from the map above).
2. `pnpm --filter @cinebook/web build`: paste the bundle table and the before/after numbers for
   items 6 and 7; confirm `qrcode` is not in the chunks loaded by `/`.
3. With the Compose backend running, new screenshots in `reports/fix-04-screens/`:
   Home dark + light at 1440 px, Home dark at 390 px, Movie dark + light at 1440 px, Movie dark at 390 px,
   About dark, Gallery dark + light. For each, say which item(s) it proves.
4. Lighthouse desktop on the containerized Home page (rebuild the `web` image): Performance,
   Accessibility, Best Practices.
5. `git status --porcelain` shows only `apps/web/**`, the report files and possibly `pnpm-lock.yaml`.

## Report
Write `reports/fix-04-report.md` using the spec's section 12 template.
