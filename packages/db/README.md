# @raah/db

Database migrations, seed and (later) the query layer. Decision record: `docs/adr/0001-migrations.md`.

## Migrations

- Tool: [node-pg-migrate](https://github.com/salsita/node-pg-migrate) (MIT) with plain `.sql` files in
  `packages/db/migrations/`, applied in file-name order (`NNN_slug.sql`, `--check-order` enforced).
- History lives in `migrations.pgmigrations` (its own schema, so the `raah_app` grants on `public` never reach it).
  Each file runs in its own transaction under an advisory lock; re-running `up` is a no-op.
- `docs/build-pack/02-schema.sql` stays the full reference schema. `test/migrations.db.test.ts` checks that
  the migrated database has the same tables, columns, indexes and policies as that file.

```bash
pnpm migrate                         # repo root: loads .env, applies pending migrations (pnpm dev does this too)
DATABASE_URL=... pnpm --filter @raah/db migrate up
DATABASE_URL=<throwaway db> TEST_DATABASE_ADMIN_URL=<url to the postgres db> pnpm test:db
```

The migrations create the extensions `postgis`, `btree_gist` and `pgcrypto` (`IF NOT EXISTS`). The
migrating user must be able to create them, or they must already exist in the database (template).
A database that was built by running `02-schema.sql` directly has no migration history; recreate it
before switching it to migrations.

### Forward-only rule

Migrations are **forward-only**: files have an `-- Up Migration` section and no down section, so
`migrate down` refuses to run. To undo a change, write a new migration that reverses it. Reasons: down
scripts on real data are rarely tested and can destroy data; restores come from backups, not from down
scripts.

### Writing a migration

1. Change `docs/build-pack/02-schema.sql` and `tests/schema/schema_test.sql` first (CLAUDE.md rule).
2. Add the next file, `packages/db/migrations/NNN_slug.sql`, starting with `-- Up Migration`, holding
   the same DDL. Never edit a migration that has been merged; add a new one.
3. A new tenant table also needs, in the same migration: `ENABLE ROW LEVEL SECURITY` + the
   `tenant_isolation` policy, the `touch` updated_at trigger, the `num` readable-number trigger when it has
   a `number`, and `GRANT ... TO raah_app` (grants made by `012` only covered the tables that existed then).
4. Destructive changes on real data (drop column/table, type narrowing) need a `decision-needed` issue
   first (`docs/agents/ESCALATION.md`).
5. `pnpm test:db` must pass, including the parity check with `02-schema.sql`.

## Tenancy middleware (F-04)

Application code gets database access only through `src/tenancy.ts`:

- `createTenantPool(url, opts?)` returns a narrow handle `{ withTenant(companyId, fn), end() }`; there is no raw
  `query()` / `connect()`. Connections run as `raah_app` (`-c role=raah_app`). A URL or config that sets `options`
  is rejected (pg would let it silently replace the role).
- **The URL's user must be a LOGIN role that is only a member of `raah_app`** (no superuser, no BYPASSRLS, owns
  no tables), e.g. `CREATE ROLE raah_login LOGIN PASSWORD '...' IN ROLE raah_app;` per environment. Never use the
  migration owner: it could `SET ROLE NONE` out of RLS. `withTenant` checks this on every transaction and refuses
  (destroying the connection) before running `fn` if the login could bypass RLS.
- `withTenant(companyId, fn)`: `BEGIN; set_config('app.company_id', $1, true); fn(client); COMMIT`
  (`ROLLBACK` on error). A missing or non-uuid `companyId` is rejected before touching the database. It fails if
  `fn` changed the session role, or swallowed an error so that the COMMIT was really a ROLLBACK. `DISCARD ALL`
  runs before the connection returns to the pool. The `client` given to `fn` stops working once the transaction ends.

Limits (RLS on a GUC cannot close these; do not treat the post-checks as a guarantee):

- `fn` must never call `set_config('app.company_id', ...)`, `SET ROLE`, or transaction-control statements
  (`COMMIT`/`ROLLBACK`/`BEGIN`). SQL injection inside `fn` could switch tenant mid-transaction; the pre-COMMIT check
  only compares the final value. If `fn` commits itself, its work is already committed when `withTenant` throws.
- The API's `DATABASE_URL` must be the `raah_login`-style role, never the migration owner. Do not create other
  `pg` pools in app code.
- `raah_app` has no privileges in schema `auth` (F-04b). Better Auth uses its own role, see below.

With no tenant set, tenant tables return 0 rows and writes fail on RLS.

## Better Auth role (F-04b)

Better Auth's tables (`auth.user`, `auth.session`, `auth.account`, `auth.verification`) have no `company_id` and
no RLS, so they are **not** reachable as `raah_app`. Decision record: `docs/adr/0002-auth-role.md`.

- Role `raah_auth` (NOLOGIN, created by migration `014`): `USAGE` on schema `auth`, `SELECT, INSERT, UPDATE,
  DELETE` on the auth tables. No `TRUNCATE`, no DDL, nothing in `public` or `app`.
- Per environment, create a LOGIN user that is only a member of `raah_auth`, e.g.
  `CREATE ROLE raah_auth_login LOGIN PASSWORD '...' IN ROLE raah_auth;`. Better Auth gets its own `pg` pool with
  that URL (`AUTH_DATABASE_URL`) and `search_path=auth`. Never give Better Auth the `raah_app` login or the
  migration owner.
- A new auth table (Better Auth plugin) needs `GRANT SELECT, INSERT, UPDATE, DELETE ... TO raah_auth` in the same
  migration. Never grant anything on `auth` to `raah_app`; the tenant-leak suite in `test/tenancy.db.test.ts`
  fails if `raah_app` can reach any table without RLS.
- App code that needs user names or emails goes through a narrow `security definer` function in `app` scoped to
  users with a membership in `app.company_id()`, never a grant on `auth`.
