# Local Development Setup

## Prerequisites

- **Node.js 24 LTS** (see `.nvmrc`)
- **pnpm 9** (`corepack enable` will install the exact version pinned in `package.json`)
- **Docker** with Docker Compose v2 (required for local Postgres/Redis and Testcontainers integration tests)
- **Bash** (macOS/Linux default, or Git Bash / WSL on Windows)

## First-Time Setup

```bash
# 1. Copy environment defaults
cp .env.example .env

# 2. Install workspace dependencies
pnpm install

# 3. Build shared packages
pnpm build

# 4. Run lint, typecheck, and unit tests
pnpm check
```

## Local Infrastructure (`scripts/dev.sh`)

`scripts/dev.sh` automatically merges every `infra/compose/*.yml` file in sorted order under the `cinebook` Compose project. Later phases extend the stack by adding new files without modifying existing ones.

| Command                           | Description                                                                                               |
| --------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `./scripts/dev.sh up`             | Start Postgres 17 and Redis 7.4 (plus any services added in later phases) in detached mode.               |
| `./scripts/wait-for-healthy.sh`   | Wait up to 90 s until every container in the `cinebook` project reports healthy.                          |
| `./scripts/dev.sh ps`             | Show container status and health checks.                                                                  |
| `./scripts/dev.sh logs [service]` | Follow logs for all services or a specific service (e.g. `postgres`, `redis`).                            |
| `./scripts/dev.sh down`           | Stop and remove containers while preserving volumes.                                                      |
| `./scripts/dev.sh reset`          | Ask for confirmation, then stop containers and delete all volumes (re-runs DB init scripts on next `up`). |

Verify the five service databases were created:

```bash
docker compose -p cinebook exec postgres psql -U "$POSTGRES_USER" -c '\l'
```

Expected databases: `cinebook_auth`, `cinebook_catalog`, `cinebook_booking`, `cinebook_payment`, `cinebook_notification`.

## Running Tests

### Unit Tests (no Docker required)

```bash
pnpm test
# or run the full check (lint + typecheck + unit tests)
pnpm check
```

### Integration Tests (Docker required)

Integration tests use Testcontainers to spin up ephemeral `postgres:17-alpine` and `redis:7.4-alpine` containers. No database mocks are used.

```bash
pnpm test:integration
```

### Formatting

```bash
pnpm format        # format files with Prettier
pnpm format:check  # verify formatting (runs in CI)
```

## Windows

- Run `.sh` scripts (such as `./scripts/dev.sh` and `./scripts/wait-for-healthy.sh`) from **Git Bash** or **WSL2** rather than PowerShell or `cmd.exe`.
- Make sure **Docker Desktop** is running with the **WSL2 engine** enabled before running Compose commands or `pnpm test:integration`.
- Configure Git to preserve LF line endings so mounted shell scripts work inside Linux containers:

  ```bash
  git config core.autocrlf false
  ```

## Troubleshooting

### Port already in use (`5432` or `6379`)

Another local PostgreSQL or Redis instance is already bound to the port. Stop the conflicting service or inspect what is listening:

- **macOS/Linux:** `lsof -i :5432` / `lsof -i :6379`
- **Windows (PowerShell):** `Get-NetTCPConnection -LocalPort 5432,6379`

### Docker daemon not running

If Testcontainers or `./scripts/dev.sh up` fails with a connection error to the Docker socket/pipe, start Docker Desktop (or the Docker Engine service on Linux) and confirm with `docker info`.

### Init script did not create databases

PostgreSQL only executes `/docker-entrypoint-initdb.d/*.sh` when the data volume is empty. Run `./scripts/dev.sh reset` (deletes volumes) followed by `./scripts/dev.sh up`.
