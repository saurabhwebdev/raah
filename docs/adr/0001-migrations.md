# 0001: Migrations with node-pg-migrate, plain SQL, forward-only

- Status: accepted (F-03, #4)
- Date: 2026-12-10

## Context

`docs/build-pack/02-schema.sql` is one file. F-03 needs ordered migrations that apply to an empty
database, are idempotent to re-run, create the `raah_app` role, and say how changes are undone. The
build plan allows node-pg-migrate or Drizzle migrations.

## Decision

- **node-pg-migrate 8 with plain `.sql` files** in `packages/db/migrations/NNN_slug.sql`. The schema uses
  RLS policies, exclusion constraints, triggers and `DO` blocks; SQL keeps them exactly as written and
  reviewable. Drizzle would need its own TypeScript schema mirror of the same DDL (two sources of truth),
  and we have not chosen Drizzle as the query layer.
- **History table in its own schema** (`migrations.pgmigrations`), so `GRANT ... ON ALL TABLES IN SCHEMA
  public TO raah_app` never gives the app role write access to migration history.
- **Forward-only.** No down sections; `migrate down` refuses. A mistake is fixed by a new migration.
- **`02-schema.sql` stays the reference.** Migrations are derived from it; a DB test checks the migrated
  database has the same columns, indexes and policies.
- The initial split follows the sections of `02-schema.sql` (13 files). Triggers, RLS and grants for the
  first set of tables are applied together in `012`; later migrations add them per new table.

## Consequences

- Every schema change touches three places: `02-schema.sql`, `tests/schema/schema_test.sql`, a new
  migration. The parity test catches drift between the first two and the migrations.
- Databases built directly from `02-schema.sql` have no history and must be recreated.
- Better Auth tables are carried over as-is; when F-05 installs Better Auth, its generated DDL lands as a
  new migration if it differs.
