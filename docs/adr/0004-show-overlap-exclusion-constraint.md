# ADR 0004: Show Overlap Prevention via PostgreSQL Exclusion Constraint

- **Status:** Accepted
- **Date:** 2026-12-20

## Context

Two movies cannot run in the same auditorium at the same time—and each screen needs a 20-minute cleaning/turnover gap between consecutive scheduled shows. Checking for overlaps with a `SELECT` before `INSERT` in application code has a classic check-then-act race: two admins (or two show-generator instances) can simultaneously read "no overlap" and both insert conflicting shows.

## Decision

Enforce non-overlapping shows **inside PostgreSQL** using a GiST exclusion constraint backed by `btree_gist`:

```sql
CONSTRAINT no_overlap EXCLUDE USING gist (
  screen_id WITH =,
  tstzrange(starts_at, ends_at + interval '20 minutes') WITH &&
) WHERE (status = 'SCHEDULED')
```

The `catalog-service` catches SQLSTATE `23P01` (`exclusion_violation`) and maps it to HTTP `409 SHOW_OVERLAP` on admin writes (and skips the slot inside the idempotent show generator).

## Alternatives considered

- **Application-level `SELECT` before `INSERT`:** Rejected because concurrent transactions under default `READ COMMITTED` cannot see each other's uncommitted rows, allowing double-scheduled screens.
- **`SERIALIZABLE` isolation for show creation:** Rejected because it increases retry overhead on unrelated writes and still relies on application developers remembering to use it on every write path.
- **Advisory locks per screen:** More moving parts and still bypassable by manual SQL or scripts.

## Consequences

- Overlapping scheduled shows on the same screen are **mathematically impossible** regardless of replica count, race conditions, or manual SQL.
- Cancelled shows (`status = 'CANCELLED'`) are excluded by the partial `WHERE` clause, freeing the slot for rescheduling immediately.
- Requires the `btree_gist` PostgreSQL extension (available in `postgres:17-alpine` by default) and adds a small GiST index maintenance cost on show inserts/updates.
