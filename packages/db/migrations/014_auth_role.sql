-- Up Migration
-- F-04b (#49): Better Auth gets its own role; raah_app loses every privilege on the auth schema.
-- Before this, 012 gave raah_app full DML on auth.* (no RLS), so any tenant transaction could read or change
-- every company's users, password hashes and session tokens. Decision record: docs/adr/0002-auth-role.md.
-- Derived from docs/build-pack/02-schema.sql (roles + grants sections). Forward-only: see packages/db/README.md.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'raah_auth') THEN
    -- a LOGIN user that is only a member of raah_auth is created per environment (Better Auth's own pool)
    CREATE ROLE raah_auth NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;
  END IF;
END $$;

-- raah_app: nothing in auth (tables, sequences, functions, the schema itself).
REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM raah_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA auth FROM raah_app;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA auth FROM raah_app;
REVOKE ALL ON SCHEMA auth FROM raah_app;

-- raah_auth: only what Better Auth needs. No TRUNCATE, no DDL, nothing in public/app.
GRANT USAGE ON SCHEMA auth TO raah_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA auth TO raah_auth;
