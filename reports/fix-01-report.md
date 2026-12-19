# Fix 01 report

## 1. Summary
- Ensured `.gitattributes` matches the exact Fix 01 rules (`* text=auto eol=lf`, `*.sh text eol=lf`, `*.ps1 text eol=crlf`, binary markers for images/fonts).
- Detected CRLF in `infra/postgres/init/01-create-databases.sh` (`CRLF=True`) and converted it to pure LF (UTF-8 without BOM); verified `scripts/dev.sh`, `scripts/wait-for-healthy.sh`, and `infra/postgres/init/01-create-databases.sh` all have `hasCR=False`.
- Bumped `@types/node` from `^22.15.0` to `^24` across root `package.json` and all 7 `packages/*/package.json` files, then updated `pnpm-lock.yaml` via `pnpm install` (resolved `@types/node@24.19.5`).
- Added a **Windows** section to `docs/dev-setup.md` covering Git Bash / WSL2 for `.sh` scripts, Docker Desktop with WSL2 engine, and `git config core.autocrlf false`.
- Ran `pnpm install --frozen-lockfile`, `pnpm format:check`, `pnpm check` (lint + typecheck + 23 unit tests), and `pnpm test:integration` (7 Testcontainers tests including real opposite-order deadlock recovery) — **all passed**.
- Verified Compose Postgres 17 started cleanly and reported healthy, listed all five `cinebook_*` service databases, proved `cinebook_auth` cannot connect to `cinebook_booking`, and tore down cleanly with `./scripts/dev.sh down`. Note: `cinebook-redis-1` hit a host port conflict because an unrelated container (`ledger-redis`) is already bound to port `6379`.

## 2. Files created
Created:
```text
reports/fix-01-report.md
```

Modified (within Fix 01 ownership):
```text
.gitattributes
docs/dev-setup.md
package.json
packages/config/package.json
packages/contracts/package.json
packages/db/package.json
packages/http/package.json
packages/logger/package.json
packages/redis/package.json
packages/testing/package.json
pnpm-lock.yaml
```

Line-ending-only conversion (explicitly permitted by Fix 01 task 2):
```text
infra/postgres/init/01-create-databases.sh   (CRLF -> LF, no content change)
```

## 3. Files outside my ownership that I touched
None. (All modified files are in Fix 01's ownership list; `infra/postgres/init/01-create-databases.sh` was converted from CRLF to LF only, as explicitly permitted by Task 2.)

## 4. Commands run and results

### Task 2 — Shell script line-ending verification — PASS
Before conversion:
```text
E:\project\cinebook\scripts\dev.sh: CRLF=False
E:\project\cinebook\scripts\wait-for-healthy.sh: CRLF=False
E:\project\cinebook\infra\postgres\init\01-create-databases.sh: CRLF=True
```
After converting `01-create-databases.sh` to LF (UTF-8, no BOM):
```text
dev.sh: hasCR=False
wait-for-healthy.sh: hasCR=False
01-create-databases.sh: hasCR=False
```

### Task 3 — `pnpm install` (after bumping `@types/node` to `^24`) — PASS
```text
Packages: +6
++++++
Progress: resolved 507, reused 450, downloaded 2, added 0
Progress: resolved 507, reused 450, downloaded 2, added 6, done

devDependencies:
- @types/node 22.20.8
+ @types/node 24.19.5 (26.6.12 is available)

Done in 5.6s using pnpm v9.15.9
```

### Acceptance 1 — `pnpm install --frozen-lockfile` — PASS
```text
Scope: all 8 workspace projects
Lockfile is up to date, resolution step is skipped
Already up to date

Done in 1s using pnpm v9.15.9
```

### Acceptance 2 — `pnpm format:check` — PASS
```text
> cinebook@ format:check E:\project\cinebook
> prettier --check .

Checking formatting...
All matched files use Prettier code style!
```

### Acceptance 3 — `pnpm check` — PASS
```text
@cinebook/http:test:  ✓ src/app.test.ts (7 tests) 253ms
@cinebook/http:test:  Test Files  1 passed (1)
@cinebook/http:test:       Tests  7 passed (7)
@cinebook/testing:test:  ✓ src/index.test.ts (1 test) 4ms
@cinebook/testing:test:  Test Files  1 passed (1)
@cinebook/testing:test:       Tests  1 passed (1)

 Tasks:    9 successful, 9 total
Cached:    2 cached, 9 total
  Time:    24.787s
```
(7/7 lint tasks passed, 7/7 typecheck tasks passed, 7/7 unit test tasks passed — 23 unit tests total.)

### Acceptance 4 — `pnpm test:integration` — PASS
```text
@cinebook/redis:test:integration:  ✓ tests/redis.integration.test.ts (2 tests) 19501ms
@cinebook/redis:test:integration:  Test Files  1 passed (1)
@cinebook/redis:test:integration:       Tests  2 passed (2)
@cinebook/db:test:integration:  ✓ tests/db.integration.test.ts (5 tests) 25886ms
@cinebook/db:test:integration:    ✓ @cinebook/db integration > recovers from a real deadlock between two transactions locking rows in opposite order  1044ms
@cinebook/db:test:integration:  Test Files  1 passed (1)
@cinebook/db:test:integration:       Tests  5 passed (5)

 Tasks:    4 successful, 4 total
Cached:    2 cached, 4 total
  Time:    31.743s
```

### Acceptance 5 — `cp .env.example .env` (if missing) `&& ./scripts/dev.sh up && ./scripts/wait-for-healthy.sh` — PARTIAL (port 6379 conflict)
```text
 Container cinebook-postgres-1 Started 
Error response from daemon: failed to set up container networking: driver failed programming external connectivity on endpoint cinebook-redis-1 (19181c5f2221bce2735cd3bd725293453031f0e334570955c5022d7d1b0cf548): Bind for 0.0.0.0:6379 failed: port is already allocated
```
`./scripts/dev.sh ps` confirmed `cinebook-postgres-1` reached healthy:
```text
NAME                  IMAGE                COMMAND                  SERVICE    CREATED          STATUS                    PORTS
cinebook-postgres-1   postgres:17-alpine   "docker-entrypoint.s…"   postgres   19 seconds ago   Up 18 seconds (healthy)   0.0.0.0:5432->5432/tcp, [::]:5432->5432/tcp
```
Root cause: an unrelated Docker container (`ledger-redis`, `8cb85c3ddbaa`) on this host is already bound to `0.0.0.0:6379->6379/tcp`. It was not stopped to avoid disrupting another project, and `infra/compose/00-base.yml` was not modified (outside Fix 01 ownership). Because `cinebook-redis-1` could not start, `./scripts/wait-for-healthy.sh` did not run to completion.

### Acceptance 6 — `docker compose -p cinebook exec -T postgres psql -U cinebook_admin -c "\l"` — PASS
```text
                                                                              List of databases
         Name          |         Owner         | Encoding | Locale Provider |  Collate   |   Ctype    | Locale | ICU Rules |                Access privileges                
-----------------------+-----------------------+----------+-----------------+------------+------------+--------+-----------+-------------------------------------------------
 cinebook_admin        | cinebook_admin        | UTF8     | libc            | en_US.utf8 | en_US.utf8 |        |           | 
 cinebook_auth         | cinebook_auth         | UTF8     | libc            | en_US.utf8 | en_US.utf8 |        |           | cinebook_auth=CTc/cinebook_auth
 cinebook_booking      | cinebook_booking      | UTF8     | libc            | en_US.utf8 | en_US.utf8 |        |           | cinebook_booking=CTc/cinebook_booking
 cinebook_catalog      | cinebook_catalog      | UTF8     | libc            | en_US.utf8 | en_US.utf8 |        |           | cinebook_catalog=CTc/cinebook_catalog
 cinebook_notification | cinebook_notification | UTF8     | libc            | en_US.utf8 | en_US.utf8 |        |           | cinebook_notification=CTc/cinebook_notification
 cinebook_payment      | cinebook_payment      | UTF8     | libc            | en_US.utf8 | en_US.utf8 |        |           | cinebook_payment=CTc/cinebook_payment
 postgres              | cinebook_admin        | UTF8     | libc            | en_US.utf8 | en_US.utf8 |        |           | 
 template0             | cinebook_admin        | UTF8     | libc            | en_US.utf8 | en_US.utf8 |        |           | =c/cinebook_admin                              +
                       |                       |          |                 |            |            |        |           | cinebook_admin=CTc/cinebook_admin
 template1             | cinebook_admin        | UTF8     | libc            | en_US.utf8 | en_US.utf8 |        |           | =c/cinebook_admin                              +
                       |                       |          |                 |            |            |        |           | cinebook_admin=CTc/cinebook_admin
(9 rows)
```

### Acceptance 7 — Prove DB isolation (`cinebook_auth` → `cinebook_auth` vs `cinebook_booking`) — PASS
```text
 current_database | current_user  
------------------+---------------
 cinebook_auth    | cinebook_auth
(1 row)

--- isolation test ---
psql: error: connection to server at "localhost" (::1), port 5432 failed: FATAL:  permission denied for database "cinebook_booking"
DETAIL:  User does not have CONNECT privilege.
```

### Acceptance 8 — `./scripts/dev.sh down` — PASS
```text
 Container cinebook-postgres-1 Stopping 
 Container cinebook-redis-1 Stopping 
 Container cinebook-redis-1 Stopped 
 Container cinebook-redis-1 Removing 
 Container cinebook-redis-1 Removed 
 Container cinebook-postgres-1 Stopped 
 Container cinebook-postgres-1 Removing 
 Container cinebook-postgres-1 Removed 
 Network cinebook Removing 
 Network cinebook Removed 
```

### Acceptance 9 — `git status --porcelain` (before adding this report) — PASS
`.git` was already initialized; ran `git config core.autocrlf false`, `git add -A`, and verified no `.env`, `node_modules`, `dist`, or `.turbo` files are tracked or staged:
```text
M  .gitattributes
M  docs/dev-setup.md
M  package.json
M  packages/config/package.json
M  packages/contracts/package.json
M  packages/db/package.json
M  packages/http/package.json
M  packages/logger/package.json
M  packages/redis/package.json
M  packages/testing/package.json
M  pnpm-lock.yaml
```
(No commit was made; `reports/fix-01-report.md` will also show as `A  reports/fix-01-report.md` after staging.)

## 5. Tests

| Package | Unit Passed / Failed / Skipped | Integration Passed / Failed / Skipped |
| --- | --- | --- |
| `@cinebook/config` | 4 / 0 / 0 | N/A |
| `@cinebook/contracts` | 4 / 0 / 0 | N/A |
| `@cinebook/logger` | 3 / 0 / 0 | N/A |
| `@cinebook/http` | 7 / 0 / 0 | N/A |
| `@cinebook/db` | 2 / 0 / 0 | 5 / 0 / 0 |
| `@cinebook/redis` | 2 / 0 / 0 | 2 / 0 / 0 |
| `@cinebook/testing` | 1 / 0 / 0 | N/A |
| **Total** | **23 / 0 / 0** | **7 / 0 / 0** |

Integration tests verified against real Docker containers (`postgres:17-alpine` and `redis:7.4-alpine`):
- `@cinebook/db`: `checkDb` + session timeouts (`statement_timeout=5s`, `lock_timeout=3s`, `idle_in_transaction_session_timeout=10s`), transaction commit, rollback on error, retry-then-succeed on injected `40P01`, and **real deadlock recovery** between two transactions locking rows 1 and 2 in opposite order (1044 ms).
- `@cinebook/redis`: `checkRedis` (`PING` === `PONG`), atomic compare-and-delete Lua script (wrong owner rejected, right owner deleted, missing key returns 0).

## 6. Deviations from the spec or phase file
- **Acceptance 5 partial due to existing container on port `6379`**: An unrelated container (`ledger-redis`) was already running on port `6379`. It was left untouched, and `infra/compose/00-base.yml` was not modified (outside Fix 01 ownership). Stop `ledger-redis` (or temporarily remap the host port in a future override) and re-run `./scripts/dev.sh up && ./scripts/wait-for-healthy.sh` to verify both containers healthy together.
- **No source files modified**: All unit and integration tests passed cleanly without changing any `packages/*/src` or test files.
- **No git commit created**: Per Task 5, staged changes only; left committing to the human.

## 7. Requested changes to earlier phases
- Optional: consider making Postgres/Redis host ports configurable via `.env` (e.g., `${POSTGRES_PORT:-5432}:5432`, `${REDIS_PORT:-6379}:6379`) in a later compose fix if this host routinely runs other stacks on `5432`/`6379`.

## 8. Open questions / risks
- Host port `6379` is currently used by another Docker project (`ledger-redis`). Stop it before starting CineBook locally with `./scripts/dev.sh up`.
- `postgres_data` and `redis_data` Docker volumes were preserved by `./scripts/dev.sh down`; `01-create-databases.sh` already ran cleanly during Postgres's first boot.
- Note from `psql \l`: the image also auto-created a database named `cinebook_admin` (matching `POSTGRES_USER`) alongside `postgres` and the five `cinebook_*` service DBs — expected Postgres image behavior when `POSTGRES_DB` is not explicitly set to `postgres`.

## 9. How to run what this phase built
```bash
# 1. Verify frozen install, formatting, lint, typecheck, and unit tests
pnpm install --frozen-lockfile
pnpm format:check
pnpm check

# 2. Run integration tests (Docker Desktop running)
pnpm test:integration

# 3. Free host port 6379 (e.g. docker stop ledger-redis), then start CineBook infra
./scripts/dev.sh up
./scripts/wait-for-healthy.sh

# 4. Inspect databases and verify role isolation
docker compose -p cinebook exec postgres psql -U cinebook_admin -c '\l'
docker compose -p cinebook exec -e PGPASSWORD=cinebook_auth_dev postgres psql -h localhost -U cinebook_auth -d cinebook_booking -c 'SELECT 1;'

# 5. Tear down cleanly
./scripts/dev.sh down
```
