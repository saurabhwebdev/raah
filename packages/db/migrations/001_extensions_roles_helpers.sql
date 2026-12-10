-- Up Migration
-- Extensions, helper schemas, raah_app role, helper functions, companies and readable-number counters.
-- Derived from docs/build-pack/02-schema.sql (lines 24-93 at F-03). Forward-only: see packages/db/README.md.

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS btree_gist;  -- exclusion constraint: a van's trips must not overlap
CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- digest() for hashing; gen_random_uuid() is core in PG13+

CREATE SCHEMA IF NOT EXISTS app;   -- helper functions
CREATE SCHEMA IF NOT EXISTS auth;  -- Better Auth tables

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'raah_app') THEN
    CREATE ROLE raah_app NOLOGIN;   -- a LOGIN user that is a member of raah_app is created per environment
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- Helper functions
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.company_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.company_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app.touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- -----------------------------------------------------------------------------
-- Tenants
-- -----------------------------------------------------------------------------
CREATE TABLE companies (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9-]{2,32}$'),
  name          text NOT NULL,
  legal_name    text,
  gstin         text CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z0-9]{13}$'),
  state_code    text,                       -- GST state code, e.g. '27' Maharashtra
  timezone      text NOT NULL DEFAULT 'Asia/Kolkata',
  locale        text NOT NULL DEFAULT 'en-IN',
  plan          text NOT NULL DEFAULT 'trial',
  custom        jsonb NOT NULL DEFAULT '{}',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Per-company counters for readable numbers.
CREATE TABLE number_sequences (
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind        text NOT NULL,                -- 'ORD', 'STP', ...
  last_value  bigint NOT NULL,
  PRIMARY KEY (company_id, kind)
);

-- BEFORE INSERT trigger: fills NEW.number as '<PREFIX>-000123' (6+ digits).
CREATE OR REPLACE FUNCTION app.assign_number() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v bigint;
  prefix text := TG_ARGV[0];
BEGIN
  IF NEW.number IS NULL THEN
    INSERT INTO number_sequences AS s (company_id, kind, last_value)
    VALUES (NEW.company_id, prefix, 1)
    ON CONFLICT (company_id, kind) DO UPDATE SET last_value = s.last_value + 1
    RETURNING last_value INTO v;
    NEW.number := prefix || '-' || CASE WHEN v < 1000000 THEN lpad(v::text, 6, '0') ELSE v::text END;
  END IF;
  RETURN NEW;
END $$;
