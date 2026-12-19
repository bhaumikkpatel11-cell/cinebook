# @cinebook/db

PostgreSQL helpers built on `pg` and `node-pg-migrate`.

## API

- `createPool({ connectionString, max, statementTimeoutMs = 5000, lockTimeoutMs = 3000, idleInTransactionSessionTimeoutMs = 10000, applicationName })` — creates a `pg.Pool` that enforces session timeouts on every connection via startup `options`.
- `withTransaction(pool, fn, { isolation?, retries = 3, baseDelayMs = 25 })` — runs `fn` inside a transaction, always releases the client, rolls back on error, and retries SQLSTATE `40P01` (deadlock) and `40001` (serialization failure) with exponential backoff + jitter.
- `isUniqueViolation(err, constraint?)`, `isDeadlock(err)`, `isSerializationFailure(err)` — SQLSTATE error guards.
- `runMigrations({ databaseUrl, dir, migrationsTable })` — runs `node-pg-migrate` migrations upward.
- `checkDb(pool)` — readiness check (`SELECT 1`).
