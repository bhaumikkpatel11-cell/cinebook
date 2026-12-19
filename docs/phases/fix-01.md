# Fix 01 — Finish and harden Phase 01

> Read `docs/spec/00-project-spec.md` first. This fix file temporarily grants
> ownership of the files listed below **only**. Everything else stays untouched.

## Why
The Phase 01 review found:
1. Acceptance criteria 4–7 (everything that needs Docker) were never run.
2. The repo is not under git, so criterion 8 could not be checked.
3. The host is Windows: shell scripts and the Postgres init script can get CRLF
   line endings and then fail inside Linux containers.
4. `@types/node` is 22 while the runtime is Node 24.
5. Prettier reformatted 11 files *after* `pnpm check` ran, so the final code was never re-checked.

## Files this fix may edit or create
```
/.gitattributes                                 (new)
/package.json                                   (devDependencies only)
/packages/*/package.json                        (devDependencies only)
/pnpm-lock.yaml                                 (through pnpm only)
/docs/dev-setup.md                              (add a "Windows" section)
/reports/fix-01-report.md                       (new)
```
Do not change any source code in `packages/*/src` or tests unless an acceptance
command below fails. If one fails, fix the smallest thing possible in that
package's own files and explain it in the report.

## Tasks
1. **`.gitattributes`** at the repo root:
   ```
   * text=auto eol=lf
   *.sh text eol=lf
   *.ps1 text eol=crlf
   *.png binary
   *.jpg binary
   *.woff2 binary
   ```
2. **Line endings:** convert `scripts/*.sh` and `infra/postgres/init/*.sh` to LF
   (allowed even though they are Phase 01 files: line endings only, no content change).
   Verify with `file scripts/*.sh infra/postgres/init/*.sh` or an equivalent check
   that reports no CRLF.
3. **`@types/node`:** bump to `^24` everywhere it is declared. Run `pnpm install`.
4. **`docs/dev-setup.md`:** add a "Windows" section: run the `.sh` scripts from Git Bash
   or WSL2; Docker Desktop must be running with the WSL2 engine; set `git config core.autocrlf false`.
5. **Git** (the human may already have done this, so check first):
   `git init` (if needed), then `git add -A` and verify that `git status --porcelain`
   lists only Phase 01 + Fix 01 files and that no `.env`, `node_modules`, `dist` or `.turbo`
   is staged. **Do not commit.** The human commits.

## Acceptance (run all, in order, with Docker Desktop running)
1. `pnpm install --frozen-lockfile`
2. `pnpm format:check`
3. `pnpm check`
4. `pnpm test:integration` → db and redis integration tests pass, including the real
   opposite-order deadlock test
5. `cp .env.example .env` (if missing) `&& ./scripts/dev.sh up && ./scripts/wait-for-healthy.sh`
6. `docker compose -p cinebook exec postgres psql -U <admin user> -c '\l'` → shows
   `cinebook_auth`, `cinebook_catalog`, `cinebook_booking`, `cinebook_payment`, `cinebook_notification`
7. For one service DB, prove the isolation: connect as `cinebook_auth`'s role and
   confirm it **cannot** connect to `cinebook_booking` (paste the error)
8. `./scripts/dev.sh down`
9. `git status --porcelain` output pasted in the report

## Report
Write `reports/fix-01-report.md` using the spec's section 12 template.
