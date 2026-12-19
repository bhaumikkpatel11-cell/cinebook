# @cinebook/testing

Testcontainers helpers for integration tests against real PostgreSQL 17 and Redis 7.4.

## API

- `startPostgres()` — starts `postgres:17-alpine`, returns `{ url, stop }`.
- `startRedis()` — starts `redis:7.4-alpine`, returns `{ url, stop }`.
- `createTestDb(adminUrl, migrationsDir?)` — creates a randomly named database, optionally runs `node-pg-migrate` migrations, and returns `{ name, url, pool, drop }`.
- `buildDatabaseUrl(baseUrl, databaseName)` — swaps the database path in a Postgres connection URI.
