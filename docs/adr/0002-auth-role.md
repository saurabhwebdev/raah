# 0002: Better Auth gets its own database role (`raah_auth`)

- Status: accepted (F-04b, #49)
- Date: 2026-12-10

## Context

Migration `012` granted `raah_app` full DML on `auth.user`, `auth.session`, `auth.account` and
`auth.verification`. Those tables have no `company_id` and no RLS, so any tenant transaction (or SQL injection
inside one) could read or change every company's users, password hashes and session tokens. The review of
F-04 (PR #47) offered two fixes: (a) a separate role for Better Auth and no `auth` access for `raah_app`;
(b) keep `raah_app`, narrow the grants and add RLS on `auth.session` / `auth.account` by user id.

## Decision

Option (a).

- New role `raah_auth` (NOLOGIN, no superuser / BYPASSRLS / CREATEROLE / CREATEDB). It gets `USAGE` on schema
  `auth` and `SELECT, INSERT, UPDATE, DELETE` on the auth tables. No `TRUNCATE`, no DDL, nothing in `public` or `app`.
- `raah_app` has no privileges in schema `auth` (not even `USAGE`).
- Each environment creates a LOGIN user that is only a member of `raah_auth` (like `raah_login` for `raah_app`).
  Better Auth gets its own `pg` pool with that URL (`AUTH_DATABASE_URL`) and `search_path=auth`.
- Foreign keys from tenant tables to `auth."user"` (memberships, drivers, created_by ...) keep working: FK checks
  run with the table owner's rights, not the caller's.

Why not (b): Better Auth looks up sessions by token and users by email before any user is known, so a
`userId` policy would need a GUC set *before* authentication, which the caller controls. It would also mix
two isolation keys (company and user) in one role. A separate role is simpler and the catalog can verify it.

## Consequences

- Better Auth gets an `AUTH_DATABASE_URL`, separate from the API's `DATABASE_URL` (F-05 wires it).
- App code that needs a user's name or email (for example a membership list) cannot join `auth."user"` as
  `raah_app`. It must go through a narrow `security definer` function in `app` that returns only the columns
  needed, for users who have a membership in `app.company_id()`. Add these one at a time, with tests.
- New Better Auth tables (plugins) need `GRANT ... TO raah_auth` in the same migration. Never grant on `auth`
  to `raah_app`. The tenant-leak suite fails if `raah_app` can reach a table without RLS.
