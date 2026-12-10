-- =============================================================================
-- Raah delivery module - Postgres 16 + PostGIS 3.4 schema (v1)
--
-- Conventions
--   * Every business row: id uuid, company_id uuid (tenant), created_at, updated_at.
--   * Main entities also get a short readable number per company (ORD-000123) and
--     a `custom jsonb` column for customer-specific fields.
--   * Line, link and log tables (order_lines, stop_orders, gps_pings, events ...)
--     have uuid + company_id but no readable number.
--   * Money is bigint paise. Quantities are integers in the item's unit.
--   * Points are geography(Point,4326) (lon/lat, metres for distance).
--   * Statuses, failure reasons, payment types, import mappings are CONFIG rows,
--     not enums. company_id NULL = global default; a company row overrides it.
--   * Tenancy: the app connects as role raah_app (not the table owner) and runs
--       SELECT set_config('app.company_id', '<uuid>', true);   -- per transaction
--     RLS policies compare company_id with app.company_id().
--   * Better Auth connects as its own role raah_auth (DML on auth.* only); raah_app has
--     no privileges in the auth schema (F-04b, docs/adr/0002-auth-role.md).
--   * events is append-only (UPDATE/DELETE blocked by trigger) and NOTIFYs
--     channel 'raah_events' for the live view.
--   * v1 UI is English only. Config labels are label_en + translations jsonb
--     ({"hi": "..."}) so more languages can be added without a migration.
--   * Several trips per van per day are allowed (trip_seq), with a reload gap at the depot.
--   * This file is the reference schema. Databases are built by the forward-only migrations in
--     packages/db/migrations (derived from this file; a DB test checks they match). See docs/adr/0001-migrations.md.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS btree_gist;  -- exclusion constraint: a van's trips must not overlap
CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- digest() for hashing; gen_random_uuid() is core in PG13+

CREATE SCHEMA IF NOT EXISTS app;   -- helper functions
CREATE SCHEMA IF NOT EXISTS auth;  -- Better Auth tables

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'raah_app') THEN
    CREATE ROLE raah_app NOLOGIN;   -- a LOGIN user that is a member of raah_app is created per environment
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'raah_auth') THEN
    -- Better Auth's role; a LOGIN user that is only a member of raah_auth is created per environment
    CREATE ROLE raah_auth NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;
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

-- -----------------------------------------------------------------------------
-- Better Auth (core tables + phone-number plugin columns).
-- Generated by Better Auth's CLI in practice; kept here so the schema is complete.
-- Regenerate against the installed Better Auth version before the first migration.
-- Better Auth connects as raah_auth (its own pool, search_path auth); raah_app cannot touch these tables.
-- -----------------------------------------------------------------------------
CREATE TABLE auth."user" (
  id                    text PRIMARY KEY,
  name                  text NOT NULL,
  email                 text NOT NULL UNIQUE,
  "emailVerified"       boolean NOT NULL DEFAULT false,
  image                 text,
  "phoneNumber"         text UNIQUE,
  "phoneNumberVerified" boolean,
  "createdAt"           timestamptz NOT NULL DEFAULT now(),
  "updatedAt"           timestamptz NOT NULL DEFAULT now(),
  "lastCompanyId"       uuid REFERENCES companies(id) ON DELETE SET NULL  -- "last used" company (F-05); not a Better Auth field
);
CREATE TABLE auth.session (
  id          text PRIMARY KEY,
  "expiresAt" timestamptz NOT NULL,
  token       text NOT NULL UNIQUE,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "ipAddress" text,
  "userAgent" text,
  "userId"    text NOT NULL REFERENCES auth."user"(id) ON DELETE CASCADE
);
CREATE TABLE auth.account (
  id                      text PRIMARY KEY,
  "accountId"             text NOT NULL,
  "providerId"            text NOT NULL,
  "userId"                text NOT NULL REFERENCES auth."user"(id) ON DELETE CASCADE,
  "accessToken"           text,
  "refreshToken"          text,
  "idToken"               text,
  "accessTokenExpiresAt"  timestamptz,
  "refreshTokenExpiresAt" timestamptz,
  scope                   text,
  password                text,
  "createdAt"             timestamptz NOT NULL DEFAULT now(),
  "updatedAt"             timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE auth.verification (
  id          text PRIMARY KEY,
  identifier  text NOT NULL,
  value       text NOT NULL,
  "expiresAt" timestamptz NOT NULL,
  "createdAt" timestamptz DEFAULT now(),
  "updatedAt" timestamptz DEFAULT now()
);
CREATE INDEX ON auth.session ("userId");
CREATE INDEX ON auth.account ("userId");
CREATE INDEX ON auth.verification (identifier);

-- -----------------------------------------------------------------------------
-- People and access
-- -----------------------------------------------------------------------------
CREATE TABLE memberships (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id     text NOT NULL REFERENCES auth."user"(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('owner','admin','dispatcher','accountant','driver','viewer')),
  depot_ids   uuid[],                       -- NULL = all depots
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, user_id)
);

-- Active memberships of one user across companies (the company picker, X-Company-Id check).
-- SECURITY DEFINER because memberships is RLS-protected per company and a user's companies are, by
-- definition, not known before login. Only the verified session's user id may be passed (F-05).
CREATE FUNCTION app.user_memberships(p_user_id text)
RETURNS TABLE (company_id uuid, company_name text, role text, depot_ids uuid[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT m.company_id, c.name, m.role, m.depot_ids
    FROM public.memberships m JOIN public.companies c ON c.id = m.company_id
   WHERE m.user_id = p_user_id AND m.active
   ORDER BY c.name, m.company_id
$$;
REVOKE ALL ON FUNCTION app.user_memberships(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.user_memberships(text) TO raah_app;

-- -----------------------------------------------------------------------------
-- Configuration (company_id NULL = global default, seeded below)
-- -----------------------------------------------------------------------------
CREATE TABLE status_definitions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid REFERENCES companies(id) ON DELETE CASCADE,
  entity      text NOT NULL CHECK (entity IN ('order','order_line','trip','stop','payment','cash_handover','plan_run')),
  code        text NOT NULL CHECK (code ~ '^[a-z_]+$'),
  label_en    text NOT NULL,
  translations jsonb NOT NULL DEFAULT '{}',  -- {"hi": "..."}; v1 UI shows label_en
  is_terminal boolean NOT NULL DEFAULT false,
  sort        int NOT NULL DEFAULT 0,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (company_id, entity, code)
);

CREATE TABLE status_transitions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid REFERENCES companies(id) ON DELETE CASCADE,
  entity      text NOT NULL,
  from_code   text NOT NULL,
  to_code     text NOT NULL,
  roles       text[] NOT NULL,              -- who may trigger: 'system','driver','dispatcher',...
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (company_id, entity, from_code, to_code)
);

CREATE TABLE failure_reasons (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid REFERENCES companies(id) ON DELETE CASCADE,
  code                text NOT NULL CHECK (code ~ '^[a-z_]+$'),
  label_en            text NOT NULL,
  translations        jsonb NOT NULL DEFAULT '{}',  -- {"hi": "..."}; v1 UI shows label_en
  applies_to          text NOT NULL DEFAULT 'stop' CHECK (applies_to IN ('stop','order_line')),
  default_next_action text NOT NULL CHECK (default_next_action IN ('retry_today','retry_tomorrow','return_to_depot','cancel')),
  requires_photo      boolean NOT NULL DEFAULT false,
  requires_note       boolean NOT NULL DEFAULT false,
  sort                int NOT NULL DEFAULT 0,
  active              boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (company_id, code)
);

CREATE TABLE payment_types (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid REFERENCES companies(id) ON DELETE CASCADE,
  code               text NOT NULL CHECK (code ~ '^[a-z_]+$'),
  label_en           text NOT NULL,
  translations       jsonb NOT NULL DEFAULT '{}',  -- {"hi": "..."}; v1 UI shows label_en
  is_cash            boolean NOT NULL DEFAULT false,   -- goes into the driver's cash handover
  is_credit          boolean NOT NULL DEFAULT false,   -- no money collected, adds to outlet balance
  requires_reference boolean NOT NULL DEFAULT false,   -- UPI ref / cheque number
  requires_photo     boolean NOT NULL DEFAULT false,
  sort               int NOT NULL DEFAULT 0,
  active             boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (company_id, code)
);

CREATE TABLE import_mappings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name        text NOT NULL,
  entity      text NOT NULL CHECK (entity IN ('outlet','item','order','vehicle','driver')),
  mapping     jsonb NOT NULL,     -- {"columns": {"Party Name": "name", ...}, "defaults": {...}, "transforms": {...}}
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, entity, name)
);

CREATE TABLE company_settings (
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  key         text NOT NULL,     -- 'plan.buffer_minutes', 'delivery.require_photo', ...
  value       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, key)
);

-- Encrypted per-company secrets: Google Maps API key, WhatsApp provider token, SMS key.
-- Encrypted in the app with the server key (envelope encryption); never returned by the API.
CREATE TABLE company_secrets (
  company_id   uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  key          text NOT NULL,     -- 'geocoder.google.api_key', 'whatsapp.token', ...
  value_encrypted bytea NOT NULL,
  key_version  int NOT NULL DEFAULT 1,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, key)
);

-- Traffic model (POC: traffic.yml). source = 'estimate' until calibrated from real arrivals.
CREATE TABLE traffic_profiles (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number            text NOT NULL,
  name              text NOT NULL,
  lgv_speed_factor  numeric(4,2) NOT NULL DEFAULT 1.10 CHECK (lgv_speed_factor BETWEEN 0.5 AND 3),
  hourly_factors    jsonb NOT NULL,     -- {"weekday": [24 numbers], "saturday": [...], "sunday": [...]}
  default_zone_factor numeric(4,2) NOT NULL DEFAULT 1.00,
  source            text NOT NULL DEFAULT 'estimate' CHECK (source IN ('estimate','calibrated','learned')),
  min_samples       int NOT NULL DEFAULT 30,      -- learned cells with fewer samples fall back to these factors
  calibrated_at     timestamptz,
  calibration_stats jsonb,              -- sample size, error before/after
  active            boolean NOT NULL DEFAULT true,
  custom            jsonb NOT NULL DEFAULT '{}',
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number)
);

-- -----------------------------------------------------------------------------
-- Master data
-- -----------------------------------------------------------------------------
CREATE TABLE depots (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id            uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number                text NOT NULL,
  code                  text NOT NULL,
  name                  text NOT NULL,
  address               text,
  location              geography(Point,4326) NOT NULL,
  traffic_profile_id    uuid REFERENCES traffic_profiles(id),
  earliest_loading_time time NOT NULL DEFAULT '08:00',
  loading_bays          int  NOT NULL DEFAULT 4  CHECK (loading_bays > 0),
  loading_minutes       int  NOT NULL DEFAULT 30 CHECK (loading_minutes >= 0),
  shift_start           time NOT NULL DEFAULT '08:00',
  shift_end             time NOT NULL DEFAULT '19:00',
  plan_buffer_minutes   int  NOT NULL DEFAULT 20 CHECK (plan_buffer_minutes >= 0),
  lunch_from            time DEFAULT '13:00',
  lunch_to              time DEFAULT '15:00',
  lunch_minutes         int  NOT NULL DEFAULT 30,
  working_days          smallint[] NOT NULL DEFAULT '{1,2,3,4,5,6}',  -- ISO weekday 1=Mon .. 7=Sun
  reload_minutes        int  NOT NULL DEFAULT 30 CHECK (reload_minutes >= 0),  -- between trips of one van
  multi_trip_mode       text NOT NULL DEFAULT 'allow' CHECK (multi_trip_mode IN ('single','allow','force')),
  active                boolean NOT NULL DEFAULT true,
  custom                jsonb NOT NULL DEFAULT '{}',
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (company_id, code),
  CHECK (shift_end > shift_start)
);

-- Delivery zones (for planning splits, traffic factors and parking time).
CREATE TABLE zones (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number           text NOT NULL,
  depot_id         uuid NOT NULL REFERENCES depots(id),
  code             text NOT NULL,
  name             text NOT NULL,
  area             geography(MultiPolygon,4326),
  traffic_factor   numeric(4,2) NOT NULL DEFAULT 1.00 CHECK (traffic_factor BETWEEN 0.5 AND 3),
  parking_minutes  int NOT NULL DEFAULT 3 CHECK (parking_minutes >= 0),
  active           boolean NOT NULL DEFAULT true,
  custom           jsonb NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (company_id, code)
);

-- Depot holidays (planner and retry_tomorrow skip these and non-working weekdays).
CREATE TABLE depot_holidays (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  depot_id    uuid NOT NULL REFERENCES depots(id) ON DELETE CASCADE,
  holiday_date date NOT NULL,
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (depot_id, holiday_date)
);

-- Van access rules: no-entry or avoid areas by vehicle class, weekday and time band (configurable data).
CREATE TABLE restricted_zones (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number          text NOT NULL,
  depot_id        uuid REFERENCES depots(id),          -- NULL = all depots
  name            text NOT NULL,
  area            geography(MultiPolygon,4326) NOT NULL,
  rule            text NOT NULL DEFAULT 'no_entry' CHECK (rule IN ('no_entry','avoid')),
  vehicle_classes text[],                              -- NULL = all classes
  weekdays        smallint[] NOT NULL DEFAULT '{1,2,3,4,5,6,7}',
  time_bands      jsonb NOT NULL DEFAULT '[]',         -- [{"from":"08:00","to":"11:00"}]; [] = all day
  penalty_minutes int CHECK (penalty_minutes >= 0),    -- for rule = avoid
  source_note     text,                                -- e.g. traffic police order no. and date
  valid_from      date,
  valid_to        date,
  active          boolean NOT NULL DEFAULT true,
  custom          jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to >= valid_from)
);
CREATE INDEX restricted_zones_area_gix ON restricted_zones USING gist (area);

CREATE TABLE outlets (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number              text NOT NULL,
  external_code       text,                     -- the distributor's own party code
  name                text NOT NULL,
  kind                text,                     -- kirana, medical, paan, modern_trade ... (free text, reportable)
  owner_name          text,
  phone               text CHECK (phone IS NULL OR phone ~ '^\+?[0-9]{10,13}$'),
  whatsapp_opt_in     boolean NOT NULL DEFAULT false,
  address_line        text,
  landmark            text,
  area                text,
  city                text,
  pincode             text CHECK (pincode IS NULL OR pincode ~ '^[1-9][0-9]{5}$'),
  location            geography(Point,4326),
  geocode_quality     text CHECK (geocode_quality IN ('gps_verified','rooftop','street','area','pincode','manual','failed')),
  geocode_source      text,
  location_verified_at timestamptz,             -- set from a driver's arrival GPS
  depot_id            uuid REFERENCES depots(id),
  zone_id             uuid REFERENCES zones(id),
  opens_at            time DEFAULT '09:00',
  closes_at           time DEFAULT '20:00',
  extra_windows       jsonb NOT NULL DEFAULT '[]',   -- [{"from":"10:00","to":"13:00","days":["mon"]}]
  service_minutes     int NOT NULL DEFAULT 8 CHECK (service_minutes >= 0),
  parking_minutes     int CHECK (parking_minutes >= 0),  -- NULL = zone default
  gstin               text,
  credit_limit_paise  bigint CHECK (credit_limit_paise IS NULL OR credit_limit_paise >= 0),
  credit_days         int,
  balance_paise       bigint NOT NULL DEFAULT 0,    -- outstanding; maintained by payments/credit sales
  crates_held         int NOT NULL DEFAULT 0,       -- returnable crates at the outlet
  active              boolean NOT NULL DEFAULT true,
  custom              jsonb NOT NULL DEFAULT '{}',
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (company_id, external_code)
);
CREATE INDEX outlets_location_gix ON outlets USING gist (location);
CREATE INDEX outlets_company_name_idx ON outlets (company_id, lower(name));
CREATE INDEX outlets_company_phone_idx ON outlets (company_id, phone);

CREATE TABLE items (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number           text NOT NULL,
  sku              text NOT NULL,
  name             text NOT NULL,
  name_hi          text,
  hsn_code         text,
  gst_rate         numeric(5,2) NOT NULL DEFAULT 0 CHECK (gst_rate BETWEEN 0 AND 40),
  unit             text NOT NULL DEFAULT 'pcs',   -- pcs, box, crate, kg
  units_per_crate  int CHECK (units_per_crate > 0),
  weight_grams     int CHECK (weight_grams >= 0),
  volume_ml        int CHECK (volume_ml >= 0),
  price_paise      bigint NOT NULL DEFAULT 0 CHECK (price_paise >= 0),
  mrp_paise        bigint CHECK (mrp_paise >= 0),
  returnable_crate boolean NOT NULL DEFAULT false,
  active           boolean NOT NULL DEFAULT true,
  custom           jsonb NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (company_id, sku)
);

CREATE TABLE vehicles (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number           text NOT NULL,
  registration_no  text NOT NULL,
  model            text,                       -- 'Tata Ace', 'Bolero Pickup'
  vehicle_class    text NOT NULL DEFAULT 'lcv' CHECK (vehicle_class IN ('two_wheeler','three_wheeler','lcv','mcv','hcv')),
  capacity_crates  int NOT NULL CHECK (capacity_crates >= 0),
  capacity_kg      int NOT NULL CHECK (capacity_kg >= 0),
  capacity_volume_l int CHECK (capacity_volume_l >= 0),
  depot_id         uuid NOT NULL REFERENCES depots(id),
  speed_factor     numeric(4,2),               -- NULL = traffic profile's lgv_speed_factor
  active           boolean NOT NULL DEFAULT true,
  custom           jsonb NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (company_id, registration_no)
);

CREATE TABLE drivers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number          text NOT NULL,
  user_id         text REFERENCES auth."user"(id),   -- set when the driver first logs in with OTP
  name            text NOT NULL,
  phone           text NOT NULL CHECK (phone ~ '^\+?[0-9]{10,13}$'),
  licence_no      text,
  depot_id        uuid NOT NULL REFERENCES depots(id),
  default_vehicle_id uuid REFERENCES vehicles(id),
  language        text NOT NULL DEFAULT 'hi' CHECK (language IN ('hi','en','mr')),
  cash_limit_paise bigint,                    -- max cash a driver may carry
  active          boolean NOT NULL DEFAULT true,
  custom          jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (company_id, phone)
);

-- -----------------------------------------------------------------------------
-- Imports
-- -----------------------------------------------------------------------------
CREATE TABLE import_batches (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number       text NOT NULL,
  entity       text NOT NULL CHECK (entity IN ('outlet','item','order','vehicle','driver')),
  file_key     text NOT NULL,                -- object storage key of the uploaded file
  mapping_id   uuid REFERENCES import_mappings(id),
  status       text NOT NULL DEFAULT 'uploaded' CHECK (status IN ('uploaded','mapped','validating','needs_review','importing','done','failed')),
  stats        jsonb NOT NULL DEFAULT '{}',  -- rows, created, updated, duplicates, errors
  errors       jsonb NOT NULL DEFAULT '[]',  -- [{"row": 12, "field": "pincode", "message": "..."}]
  created_by   text REFERENCES auth."user"(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number)
);

-- -----------------------------------------------------------------------------
-- Orders
-- -----------------------------------------------------------------------------
CREATE TABLE orders (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number           text NOT NULL,
  external_ref     text,                     -- invoice/order no. from the distributor's ERP
  outlet_id        uuid NOT NULL REFERENCES outlets(id),
  depot_id         uuid NOT NULL REFERENCES depots(id),
  delivery_date    date NOT NULL,
  status           text NOT NULL DEFAULT 'new',
  priority         smallint NOT NULL DEFAULT 0,
  window_from      time,                     -- overrides outlet hours for this order
  window_to        time,
  payment_mode     text,                     -- expected payment type code, e.g. 'cash', 'credit'
  subtotal_paise   bigint NOT NULL DEFAULT 0,
  tax_paise        bigint NOT NULL DEFAULT 0,
  total_paise      bigint NOT NULL DEFAULT 0,
  collected_paise  bigint NOT NULL DEFAULT 0,
  crates           int NOT NULL DEFAULT 0,
  weight_grams     int NOT NULL DEFAULT 0,
  volume_ml        int NOT NULL DEFAULT 0,
  attempts         int NOT NULL DEFAULT 0,
  notes            text,
  source           text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','import','api')),
  import_batch_id  uuid REFERENCES import_batches(id),
  idempotency_key  text,
  custom           jsonb NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (company_id, external_ref),
  UNIQUE (company_id, idempotency_key),
  CHECK (window_to IS NULL OR window_from IS NULL OR window_to > window_from)
);
CREATE INDEX orders_day_idx ON orders (company_id, depot_id, delivery_date, status);
CREATE INDEX orders_outlet_idx ON orders (company_id, outlet_id, delivery_date);

CREATE TABLE order_lines (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  order_id           uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  line_no            int NOT NULL,
  item_id            uuid NOT NULL REFERENCES items(id),
  qty_ordered        int NOT NULL CHECK (qty_ordered > 0),
  qty_delivered      int NOT NULL DEFAULT 0 CHECK (qty_delivered >= 0),
  qty_returned       int NOT NULL DEFAULT 0 CHECK (qty_returned >= 0),
  unit_price_paise   bigint NOT NULL CHECK (unit_price_paise >= 0),
  gst_rate           numeric(5,2) NOT NULL DEFAULT 0,
  line_total_paise   bigint NOT NULL,
  status             text NOT NULL DEFAULT 'pending',
  failure_reason_code text,
  custom             jsonb NOT NULL DEFAULT '{}',
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, line_no),
  CHECK (qty_delivered + qty_returned <= qty_ordered)
);
CREATE INDEX order_lines_company_idx ON order_lines (company_id, order_id);

-- -----------------------------------------------------------------------------
-- Planning
-- -----------------------------------------------------------------------------
CREATE TABLE plan_runs (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number               text NOT NULL,
  depot_id             uuid NOT NULL REFERENCES depots(id),
  zone_id              uuid REFERENCES zones(id),       -- set when a big day is split by zone
  parent_id            uuid REFERENCES plan_runs(id),   -- zone runs point to the day's run
  plan_date            date NOT NULL,
  status               text NOT NULL DEFAULT 'queued',
  params               jsonb NOT NULL DEFAULT '{}',     -- vehicle ids, buffer, exploration level, time limit
  traffic_profile_id   uuid REFERENCES traffic_profiles(id),
  matrix_cache_id      uuid,
  solver               text NOT NULL DEFAULT 'vroom',
  solver_version       text,
  osrm_data_version    text,
  stats                jsonb NOT NULL DEFAULT '{}',     -- km, drive_s, vans_used, solve_ms, matrix_ms
  unassigned           jsonb NOT NULL DEFAULT '[]',     -- [{"order_id": ..., "reason": "time|capacity|window"}]
  error                text,
  created_by           text REFERENCES auth."user"(id),
  started_at           timestamptz,
  finished_at          timestamptz,
  applied_at           timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number)
);
CREATE INDEX plan_runs_day_idx ON plan_runs (company_id, depot_id, plan_date);

-- Cached OSRM duration/distance matrices (outlets rarely move). Matrix bytes live in object storage.
CREATE TABLE matrix_cache (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  depot_id           uuid NOT NULL REFERENCES depots(id),
  locations_hash     text NOT NULL,         -- sha256 of ordered (id, lon, lat) list
  location_ids       uuid[] NOT NULL,
  profile            text NOT NULL DEFAULT 'car',
  osrm_data_version  text NOT NULL,
  storage_key        text NOT NULL,
  size               int NOT NULL,
  compute_ms         int,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  last_used_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, depot_id, locations_hash, profile, osrm_data_version)
);
ALTER TABLE plan_runs ADD CONSTRAINT plan_runs_matrix_fk FOREIGN KEY (matrix_cache_id) REFERENCES matrix_cache(id);

-- -----------------------------------------------------------------------------
-- Execution: trips, stops, attempts, proofs
-- -----------------------------------------------------------------------------
CREATE TABLE trips (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number            text NOT NULL,
  plan_run_id       uuid REFERENCES plan_runs(id),
  depot_id          uuid NOT NULL REFERENCES depots(id),
  vehicle_id        uuid NOT NULL REFERENCES vehicles(id),
  driver_id         uuid REFERENCES drivers(id),
  trip_date         date NOT NULL,
  trip_seq          smallint NOT NULL DEFAULT 1 CHECK (trip_seq BETWEEN 1 AND 6),  -- 1st, 2nd ... trip of this van today
  status            text NOT NULL DEFAULT 'planned',
  planned_start     timestamptz,
  planned_end       timestamptz,
  planned_km        numeric(8,2),
  planned_geometry  geography(LineString,4326),
  crates_loaded     int,
  crates_returned   int,
  loading_started_at timestamptz,
  loaded_at         timestamptz,
  started_at        timestamptz,
  ended_at          timestamptz,
  actual_km         numeric(8,2),
  odometer_start    int,
  odometer_end      int,
  custom            jsonb NOT NULL DEFAULT '{}',
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (company_id, vehicle_id, trip_date, trip_seq),
  CHECK (planned_end IS NULL OR planned_start IS NULL OR planned_end > planned_start),
  -- the same van cannot have two trips at overlapping planned times
  CONSTRAINT trips_no_overlap EXCLUDE USING gist (
    vehicle_id WITH =, tstzrange(planned_start, planned_end) WITH &&)
    WHERE (planned_start IS NOT NULL AND planned_end IS NOT NULL AND status <> 'cancelled')
);
CREATE INDEX trips_day_idx ON trips (company_id, depot_id, trip_date, status);
CREATE INDEX trips_driver_idx ON trips (company_id, driver_id, trip_date);

CREATE TABLE stops (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id            uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number                text NOT NULL,
  trip_id               uuid NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  seq                   int NOT NULL CHECK (seq > 0),
  outlet_id             uuid NOT NULL REFERENCES outlets(id),
  status                text NOT NULL DEFAULT 'planned',
  planned_arrival       timestamptz,
  planned_departure     timestamptz,
  eta                   timestamptz,           -- live estimate, updated from GPS
  window_from           timestamptz,
  window_to             timestamptz,
  -- time-at-shop timestamps (the biggest planning lever; all recorded on the phone)
  arrived_at            timestamptz,
  unload_started_at     timestamptz,
  unload_finished_at    timestamptz,
  departed_at           timestamptz,
  parking_seconds       int CHECK (parking_seconds >= 0),   -- arrival to start-unload (park + walk in)
  arrival_location      geography(Point,4326),
  arrival_distance_m    int,                   -- distance from outlet location at arrival
  failure_reason_code   text,
  next_action           text CHECK (next_action IN ('retry_today','retry_tomorrow','return_to_depot','cancel')),
  attempt_no            int NOT NULL DEFAULT 1,
  custom                jsonb NOT NULL DEFAULT '{}',
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (trip_id, seq) DEFERRABLE INITIALLY DEFERRED,   -- resequencing in one transaction
  CHECK (unload_started_at IS NULL OR arrived_at IS NULL OR unload_started_at >= arrived_at),
  CHECK (departed_at IS NULL OR arrived_at IS NULL OR departed_at >= arrived_at)
);
CREATE INDEX stops_trip_idx ON stops (company_id, trip_id, seq);
CREATE INDEX stops_outlet_idx ON stops (company_id, outlet_id);

-- A stop can deliver several orders for the same outlet.
CREATE TABLE stop_orders (
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  stop_id     uuid NOT NULL REFERENCES stops(id) ON DELETE CASCADE,
  order_id    uuid NOT NULL REFERENCES orders(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (stop_id, order_id)
);
CREATE INDEX stop_orders_order_idx ON stop_orders (company_id, order_id);

CREATE TABLE attempts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  stop_id             uuid NOT NULL REFERENCES stops(id) ON DELETE CASCADE,
  order_id            uuid REFERENCES orders(id),
  attempt_no          int NOT NULL,
  outcome             text NOT NULL CHECK (outcome IN ('delivered','partial','failed')),
  failure_reason_code text,
  next_action         text CHECK (next_action IN ('retry_today','retry_tomorrow','return_to_depot','cancel')),
  notes               text,
  happened_at         timestamptz NOT NULL,
  location            geography(Point,4326),
  idempotency_key     text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, idempotency_key)
);
CREATE INDEX attempts_stop_idx ON attempts (company_id, stop_id);

CREATE TABLE proofs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  stop_id      uuid NOT NULL REFERENCES stops(id) ON DELETE CASCADE,
  attempt_id   uuid REFERENCES attempts(id),
  kind         text NOT NULL CHECK (kind IN ('photo','signature','otp','note')),
  storage_key  text,                         -- S3 key (photo/signature); NULL until uploaded
  sha256       text,
  upload_status text NOT NULL DEFAULT 'pending' CHECK (upload_status IN ('pending','uploaded','failed')),
  value        text,                         -- OTP code verified / note text
  taken_at     timestamptz NOT NULL,
  location     geography(Point,4326),
  meta         jsonb NOT NULL DEFAULT '{}',
  idempotency_key text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, idempotency_key)
);
CREATE INDEX proofs_stop_idx ON proofs (company_id, stop_id);

-- Item returns at the outlet (damaged, expired, refused) and crate movements.
CREATE TABLE returns (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number         text NOT NULL,
  stop_id        uuid NOT NULL REFERENCES stops(id),
  order_line_id  uuid REFERENCES order_lines(id),
  item_id        uuid NOT NULL REFERENCES items(id),
  qty            int NOT NULL CHECK (qty > 0),
  reason_code    text NOT NULL,              -- failure_reasons code with applies_to='order_line'
  condition      text CHECK (condition IN ('saleable','damaged','expired')),
  credit_paise   bigint NOT NULL DEFAULT 0,
  idempotency_key text NOT NULL,
  custom         jsonb NOT NULL DEFAULT '{}',
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (company_id, idempotency_key)
);

CREATE TABLE crate_movements (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  outlet_id       uuid NOT NULL REFERENCES outlets(id),
  stop_id         uuid REFERENCES stops(id),
  crates_out      int NOT NULL DEFAULT 0 CHECK (crates_out >= 0),   -- left at outlet
  crates_in       int NOT NULL DEFAULT 0 CHECK (crates_in >= 0),    -- collected back
  happened_at     timestamptz NOT NULL,
  idempotency_key text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, idempotency_key)
);
CREATE INDEX crate_movements_outlet_idx ON crate_movements (company_id, outlet_id, happened_at);

-- -----------------------------------------------------------------------------
-- Money
-- -----------------------------------------------------------------------------
CREATE TABLE payments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number            text NOT NULL,
  outlet_id         uuid NOT NULL REFERENCES outlets(id),
  stop_id           uuid REFERENCES stops(id),
  order_id          uuid REFERENCES orders(id),
  payment_type_code text NOT NULL,
  amount_paise      bigint NOT NULL CHECK (amount_paise > 0),
  reference         text,                    -- UPI ref, cheque no.
  status            text NOT NULL DEFAULT 'collected',
  driver_id         uuid REFERENCES drivers(id),
  collected_at      timestamptz NOT NULL,
  cash_handover_id  uuid,
  idempotency_key   text NOT NULL,
  custom            jsonb NOT NULL DEFAULT '{}',
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (company_id, idempotency_key)
);
CREATE INDEX payments_driver_day_idx ON payments (company_id, driver_id, collected_at);
CREATE INDEX payments_outlet_idx ON payments (company_id, outlet_id);

CREATE TABLE cash_handovers (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number           text NOT NULL,
  driver_id        uuid NOT NULL REFERENCES drivers(id),
  depot_id         uuid NOT NULL REFERENCES depots(id),
  trip_id          uuid REFERENCES trips(id),
  handover_date    date NOT NULL,
  status           text NOT NULL DEFAULT 'open',
  expected_paise   bigint NOT NULL DEFAULT 0,   -- sum of cash payments
  counted_paise    bigint,                      -- what the cashier counted
  difference_paise bigint GENERATED ALWAYS AS (counted_paise - expected_paise) STORED,
  denominations    jsonb,                       -- {"500": 12, "200": 3, ...}
  received_by      text REFERENCES auth."user"(id),
  notes            text,
  submitted_at     timestamptz,
  settled_at       timestamptz,
  custom           jsonb NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (company_id, driver_id, handover_date)
);
ALTER TABLE payments ADD CONSTRAINT payments_handover_fk FOREIGN KEY (cash_handover_id) REFERENCES cash_handovers(id);

-- GST tax invoice / delivery challan (PDF generated by a job).
CREATE TABLE invoices (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number           text NOT NULL,
  order_id         uuid NOT NULL REFERENCES orders(id),
  doc_type         text NOT NULL CHECK (doc_type IN ('tax_invoice','delivery_challan','credit_note')),
  doc_no           text NOT NULL,                -- the company's own GST series
  doc_date         date NOT NULL,
  place_of_supply  text,                         -- state code
  taxable_paise    bigint NOT NULL,
  cgst_paise       bigint NOT NULL DEFAULT 0,
  sgst_paise       bigint NOT NULL DEFAULT 0,
  igst_paise       bigint NOT NULL DEFAULT 0,
  total_paise      bigint NOT NULL,
  pdf_key          text,
  eway_bill_no     text,
  eway_bill        jsonb,                        -- stored e-way bill fields (see 06-jobs-and-integrations.md)
  custom           jsonb NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (company_id, doc_type, doc_no)
);

-- -----------------------------------------------------------------------------
-- Learned traffic: one row per driven leg (stop to stop), then aggregated per cell
-- -----------------------------------------------------------------------------
CREATE TABLE traffic_observations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  depot_id         uuid NOT NULL REFERENCES depots(id),
  trip_id          uuid NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  from_stop_id     uuid REFERENCES stops(id),      -- NULL = depot
  to_stop_id       uuid REFERENCES stops(id),      -- NULL = depot
  zone_id          uuid REFERENCES zones(id),      -- zone of the leg's midpoint
  vehicle_class    text NOT NULL,
  departed_at      timestamptz NOT NULL,
  arrived_at       timestamptz NOT NULL,
  hour_of_week     smallint NOT NULL CHECK (hour_of_week BETWEEN 0 AND 167),  -- Mon 00h = 0, local time
  free_flow_s      int NOT NULL CHECK (free_flow_s > 0),  -- OSRM time for the same leg
  actual_s         int NOT NULL CHECK (actual_s > 0),
  gps_km           numeric(7,2),
  usable           boolean NOT NULL DEFAULT true,  -- false when GPS gaps / detours make it unreliable
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX traffic_obs_cell_idx ON traffic_observations (company_id, depot_id, zone_id, vehicle_class, hour_of_week);

CREATE TABLE traffic_cells (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  traffic_profile_id uuid NOT NULL REFERENCES traffic_profiles(id) ON DELETE CASCADE,
  zone_id          uuid REFERENCES zones(id),      -- NULL = whole depot area
  vehicle_class    text NOT NULL,
  hour_of_week     smallint NOT NULL CHECK (hour_of_week BETWEEN 0 AND 167),
  factor           numeric(5,3) NOT NULL CHECK (factor > 0),   -- median(actual / free_flow), trimmed
  samples          int NOT NULL,
  p80_factor       numeric(5,3),
  computed_at      timestamptz NOT NULL DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (traffic_profile_id, zone_id, vehicle_class, hour_of_week)
);

-- -----------------------------------------------------------------------------
-- GPS (raw pings kept 90 days, then rolled up)
-- -----------------------------------------------------------------------------
CREATE TABLE gps_pings (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  driver_id   uuid NOT NULL REFERENCES drivers(id),
  trip_id     uuid REFERENCES trips(id),
  recorded_at timestamptz NOT NULL,
  location    geography(Point,4326) NOT NULL,
  accuracy_m  real,
  speed_kmh   real,
  heading     real,
  battery_pct smallint,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gps_pings_trip_idx ON gps_pings (company_id, trip_id, recorded_at);
CREATE INDEX gps_pings_time_brin ON gps_pings USING brin (recorded_at);

CREATE TABLE gps_track_daily (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  driver_id    uuid NOT NULL REFERENCES drivers(id),
  trip_id      uuid REFERENCES trips(id),
  track_date   date NOT NULL,
  track        geography(LineString,4326),     -- simplified
  km           numeric(8,2),
  moving_s     int,
  stopped_s    int,
  ping_count   int,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, driver_id, track_date)
);

-- -----------------------------------------------------------------------------
-- Event log (append-only) + live notifications
-- -----------------------------------------------------------------------------
CREATE TABLE events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq             bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  company_id      uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  occurred_at     timestamptz NOT NULL DEFAULT now(),   -- when it happened (phone time for driver actions)
  recorded_at     timestamptz NOT NULL DEFAULT now(),   -- when the server stored it
  actor_type      text NOT NULL CHECK (actor_type IN ('user','driver','api_key','system')),
  actor_id        text,
  entity_type     text NOT NULL,
  entity_id       uuid NOT NULL,
  event_type      text NOT NULL,                        -- 'stop.delivered', 'order.created', ...
  data            jsonb NOT NULL DEFAULT '{}',
  idempotency_key text,
  UNIQUE (company_id, idempotency_key)
);
CREATE INDEX events_entity_idx ON events (company_id, entity_type, entity_id, seq);
CREATE INDEX events_type_idx ON events (company_id, event_type, occurred_at);

CREATE OR REPLACE FUNCTION app.events_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'events is append-only';
END $$;
CREATE TRIGGER events_no_update BEFORE UPDATE OR DELETE ON events
  FOR EACH ROW EXECUTE FUNCTION app.events_append_only();

-- Small payload (ids only; 8 kB NOTIFY limit). The WebSocket hub reads details by id.
CREATE OR REPLACE FUNCTION app.events_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('raah_events', json_build_object(
    'company_id', NEW.company_id, 'id', NEW.id, 'seq', NEW.seq,
    'type', NEW.event_type, 'entity_type', NEW.entity_type, 'entity_id', NEW.entity_id)::text);
  RETURN NEW;
END $$;
CREATE TRIGGER events_notify AFTER INSERT ON events
  FOR EACH ROW EXECUTE FUNCTION app.events_notify();

-- -----------------------------------------------------------------------------
-- Integrations: API keys, webhooks, idempotency, outbound notifications
-- -----------------------------------------------------------------------------
CREATE TABLE api_keys (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name          text NOT NULL,
  mode          text NOT NULL CHECK (mode IN ('live','test')),
  prefix        text NOT NULL UNIQUE,         -- shown in UI, e.g. 'rk_live_ab12'
  key_hash      text NOT NULL,                -- sha256 of the full key; key shown once
  scopes        text[] NOT NULL DEFAULT '{}',
  last_used_at  timestamptz,
  revoked_at    timestamptz,
  created_by    text REFERENCES auth."user"(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE webhook_endpoints (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  url              text NOT NULL CHECK (url ~ '^https://'),
  mode             text NOT NULL DEFAULT 'live' CHECK (mode IN ('live','test')),
  event_types      text[] NOT NULL,           -- {'order.created','stop.delivered',...}
  secret_encrypted bytea NOT NULL,            -- HMAC secret, encrypted with the app key (needed to sign)
  active           boolean NOT NULL DEFAULT true,
  failure_count    int NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE webhook_deliveries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  endpoint_id     uuid NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
  event_id        uuid NOT NULL REFERENCES events(id),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','failed','dead')),
  attempts        int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_status_code int,
  last_error      text,
  delivered_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (endpoint_id, event_id)
);
CREATE INDEX webhook_deliveries_due_idx ON webhook_deliveries (status, next_attempt_at);

CREATE TABLE idempotency_keys (
  company_id      uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  key             text NOT NULL,
  method          text NOT NULL,
  path            text NOT NULL,
  request_hash    text NOT NULL,
  response_status int,
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, key)
);

CREATE TABLE notifications (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  channel             text NOT NULL DEFAULT 'whatsapp' CHECK (channel IN ('whatsapp','sms','email')),
  template            text NOT NULL,          -- 'van_nearby', 'delivery_receipt', 'delivery_failed'
  to_phone            text,
  outlet_id           uuid REFERENCES outlets(id),
  stop_id             uuid REFERENCES stops(id),
  variables           jsonb NOT NULL DEFAULT '{}',
  status              text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','delivered','read','failed','skipped')),
  provider            text,
  provider_message_id text,
  error               text,
  sent_at             timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, stop_id, template)      -- never send the same template twice for one stop
);

-- -----------------------------------------------------------------------------
-- Readable-number triggers
-- -----------------------------------------------------------------------------
CREATE TRIGGER num BEFORE INSERT ON traffic_profiles FOR EACH ROW EXECUTE FUNCTION app.assign_number('TRF');
CREATE TRIGGER num BEFORE INSERT ON depots          FOR EACH ROW EXECUTE FUNCTION app.assign_number('DEP');
CREATE TRIGGER num BEFORE INSERT ON zones           FOR EACH ROW EXECUTE FUNCTION app.assign_number('ZON');
CREATE TRIGGER num BEFORE INSERT ON restricted_zones FOR EACH ROW EXECUTE FUNCTION app.assign_number('RZN');
CREATE TRIGGER num BEFORE INSERT ON outlets         FOR EACH ROW EXECUTE FUNCTION app.assign_number('OUT');
CREATE TRIGGER num BEFORE INSERT ON items           FOR EACH ROW EXECUTE FUNCTION app.assign_number('ITM');
CREATE TRIGGER num BEFORE INSERT ON vehicles        FOR EACH ROW EXECUTE FUNCTION app.assign_number('VEH');
CREATE TRIGGER num BEFORE INSERT ON drivers         FOR EACH ROW EXECUTE FUNCTION app.assign_number('DRV');
CREATE TRIGGER num BEFORE INSERT ON import_batches  FOR EACH ROW EXECUTE FUNCTION app.assign_number('IMP');
CREATE TRIGGER num BEFORE INSERT ON orders          FOR EACH ROW EXECUTE FUNCTION app.assign_number('ORD');
CREATE TRIGGER num BEFORE INSERT ON plan_runs       FOR EACH ROW EXECUTE FUNCTION app.assign_number('PLN');
CREATE TRIGGER num BEFORE INSERT ON trips           FOR EACH ROW EXECUTE FUNCTION app.assign_number('TRP');
CREATE TRIGGER num BEFORE INSERT ON stops           FOR EACH ROW EXECUTE FUNCTION app.assign_number('STP');
CREATE TRIGGER num BEFORE INSERT ON returns         FOR EACH ROW EXECUTE FUNCTION app.assign_number('RET');
CREATE TRIGGER num BEFORE INSERT ON payments        FOR EACH ROW EXECUTE FUNCTION app.assign_number('PAY');
CREATE TRIGGER num BEFORE INSERT ON cash_handovers  FOR EACH ROW EXECUTE FUNCTION app.assign_number('CSH');
CREATE TRIGGER num BEFORE INSERT ON invoices        FOR EACH ROW EXECUTE FUNCTION app.assign_number('INV');

-- The number column is filled by the trigger, so allow NULL on insert but never after.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['traffic_profiles','depots','zones','restricted_zones','outlets','items','vehicles','drivers','import_batches',
                           'orders','plan_runs','trips','stops','returns','payments','cash_handovers','invoices'] LOOP
    EXECUTE format('ALTER TABLE %I ALTER COLUMN number DROP NOT NULL', t);
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (number IS NOT NULL) NOT VALID', t, t || '_number_set');
  END LOOP;
END $$;
-- NOT VALID CHECK is still enforced for new rows; BEFORE INSERT triggers run before CHECKs.

-- -----------------------------------------------------------------------------
-- updated_at triggers (every table with an updated_at column)
-- -----------------------------------------------------------------------------
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.table_schema, c.table_name FROM information_schema.columns c
           JOIN information_schema.tables t USING (table_schema, table_name)
           WHERE c.column_name = 'updated_at' AND t.table_type = 'BASE TABLE'
             AND c.table_schema = 'public' LOOP
    EXECUTE format('CREATE TRIGGER touch BEFORE UPDATE ON %I.%I FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at()',
                   r.table_schema, r.table_name);
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- Row-level security
-- -----------------------------------------------------------------------------
-- Tenant tables: company_id must match the session's company.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['number_sequences','memberships','import_mappings','company_settings','company_secrets',
      'traffic_profiles','depot_holidays','restricted_zones','traffic_observations','traffic_cells',
      'depots','zones','outlets','items','vehicles','drivers','import_batches','orders','order_lines','plan_runs',
      'matrix_cache','trips','stops','stop_orders','attempts','proofs','returns','crate_movements','payments',
      'cash_handovers','invoices','gps_pings','gps_track_daily','events','api_keys','webhook_endpoints',
      'webhook_deliveries','idempotency_keys','notifications'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (company_id = app.company_id()) '
                   'WITH CHECK (company_id = app.company_id())', t);
  END LOOP;
END $$;

-- Config tables: read global defaults + own rows; write own rows only.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['status_definitions','status_transitions','failure_reasons','payment_types'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY read_defaults_and_own ON %I FOR SELECT '
                   'USING (company_id IS NULL OR company_id = app.company_id())', t);
    EXECUTE format('CREATE POLICY write_own ON %I FOR ALL '
                   'USING (company_id = app.company_id()) WITH CHECK (company_id = app.company_id())', t);
  END LOOP;
END $$;

ALTER TABLE companies ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_company ON companies USING (id = app.company_id()) WITH CHECK (id = app.company_id());
-- Company sign-up and super-admin tasks run as a separate privileged role (not raah_app).

-- Grants for the application role
GRANT USAGE ON SCHEMA public, app TO raah_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO raah_app;
REVOKE UPDATE, DELETE ON events FROM raah_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO raah_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO raah_app;

-- Grants for Better Auth (raah_auth): auth.* DML only; no TRUNCATE, nothing in public/app.
-- raah_app gets nothing in auth: those tables have no RLS and hold every company's users,
-- password hashes and session tokens.
GRANT USAGE ON SCHEMA auth TO raah_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA auth TO raah_auth;

-- F-06: driver phone-OTP login. Better Auth runs as raah_auth, which cannot see tenant tables (RLS, F-04b), so the
-- two things it needs from `drivers` are narrow SECURITY DEFINER functions (same pattern as app.user_memberships).

-- Digits-only form used to compare numbers. A bare 10-digit number WITHOUT a leading '+' (how distributors type
-- Indian numbers) is treated as +91. A '+' number is already international and is never rewritten, so +6591234567
-- (Singapore) cannot match an Indian driver's 6591234567.
CREATE FUNCTION app.phone_digits(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE WHEN p !~ '^\s*\+' AND length(regexp_replace(p, '\D', '', 'g')) = 10 THEN '91' ELSE '' END
         || regexp_replace(p, '\D', '', 'g')
$$;

CREATE INDEX drivers_phone_digits_idx ON public.drivers (app.phone_digits(phone)) WHERE active;

-- Can this number log in? True only when an ACTIVE driver has it. Returns nothing else (no enumeration of data).
CREATE FUNCTION app.driver_phone_allowed(p_phone text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM public.drivers d
                  WHERE d.active AND app.phone_digits(d.phone) = app.phone_digits(p_phone))
$$;

-- After a verified OTP: link every active driver row with that number to the user, make sure the user has an
-- active `driver` membership in each of those companies (an existing membership of any role is left alone), and
-- write one event per newly linked driver. Idempotent: later logins change nothing.
CREATE FUNCTION app.link_driver_user(p_phone text, p_user_id text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE r record; n integer := 0;
BEGIN
  FOR r IN SELECT d.id, d.company_id, d.name, d.user_id FROM public.drivers d
            WHERE d.active AND app.phone_digits(d.phone) = app.phone_digits(p_phone)
              AND (d.user_id IS NULL OR d.user_id = p_user_id)
            ORDER BY d.company_id, d.id FOR UPDATE
  LOOP
    n := n + 1;
    INSERT INTO public.memberships (company_id, user_id, role) VALUES (r.company_id, p_user_id, 'driver')
      ON CONFLICT (company_id, user_id) DO NOTHING;
    IF r.user_id IS NULL THEN
      UPDATE public.drivers SET user_id = p_user_id WHERE id = r.id;
      UPDATE auth."user" SET name = r.name WHERE id = p_user_id AND name = p_phone;
      INSERT INTO public.events (company_id, actor_type, actor_id, entity_type, entity_id, event_type, data)
        VALUES (r.company_id, 'driver', r.id::text, 'driver', r.id, 'driver.user_linked',
                jsonb_build_object('user_id', p_user_id));
    END IF;
  END LOOP;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION app.driver_phone_allowed(text), app.link_driver_user(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.driver_phone_allowed(text), app.link_driver_user(text, text) TO raah_auth;
GRANT USAGE ON SCHEMA app TO raah_auth; -- only these two functions are executable by it

-- -----------------------------------------------------------------------------
-- Seed: global default configuration for Indian FMCG distribution
-- -----------------------------------------------------------------------------
INSERT INTO status_definitions (company_id, entity, code, label_en, translations, is_terminal, sort) VALUES
  (NULL,'order','new','New','{"hi": "नया"}',false,10),
  (NULL,'order','ready','Ready to plan','{"hi": "प्लान के लिए तैयार"}',false,20),
  (NULL,'order','planned','Planned','{"hi": "प्लान किया गया"}',false,30),
  (NULL,'order','loaded','Loaded','{"hi": "लोड किया गया"}',false,40),
  (NULL,'order','out_for_delivery','Out for delivery','{"hi": "डिलीवरी के लिए निकला"}',false,50),
  (NULL,'order','delivered','Delivered','{"hi": "डिलीवर हुआ"}',true,60),
  (NULL,'order','partially_delivered','Partially delivered','{"hi": "आंशिक डिलीवरी"}',true,70),
  (NULL,'order','failed','Not delivered','{"hi": "डिलीवर नहीं हुआ"}',false,80),
  (NULL,'order','returned','Returned to depot','{"hi": "डिपो वापस"}',true,90),
  (NULL,'order','cancelled','Cancelled','{"hi": "रद्द"}',true,100),
  (NULL,'order_line','pending','Pending','{"hi": "बाकी"}',false,10),
  (NULL,'order_line','delivered','Delivered','{"hi": "डिलीवर हुआ"}',true,20),
  (NULL,'order_line','partial','Partly delivered','{"hi": "आंशिक"}',true,30),
  (NULL,'order_line','refused','Refused','{"hi": "मना किया"}',true,40),
  (NULL,'trip','planned','Planned','{"hi": "प्लान किया गया"}',false,10),
  (NULL,'trip','loading','Loading','{"hi": "लोडिंग"}',false,20),
  (NULL,'trip','loaded','Loaded','{"hi": "लोड हुआ"}',false,30),
  (NULL,'trip','in_progress','On the road','{"hi": "रास्ते में"}',false,40),
  (NULL,'trip','returning','Returning to depot','{"hi": "डिपो लौट रहा"}',false,50),
  (NULL,'trip','completed','Completed','{"hi": "पूरा"}',false,60),
  (NULL,'trip','closed','Closed (cash settled)','{"hi": "बंद (कैश जमा)"}',true,70),
  (NULL,'trip','cancelled','Cancelled','{"hi": "रद्द"}',true,80),
  (NULL,'stop','planned','Planned','{"hi": "प्लान किया गया"}',false,10),
  (NULL,'stop','en_route','On the way','{"hi": "रास्ते में"}',false,20),
  (NULL,'stop','arrived','Arrived','{"hi": "पहुँच गया"}',false,30),
  (NULL,'stop','unloading','Unloading','{"hi": "सामान उतार रहे"}',false,40),
  (NULL,'stop','delivered','Delivered','{"hi": "डिलीवर हुआ"}',true,50),
  (NULL,'stop','partially_delivered','Partially delivered','{"hi": "आंशिक डिलीवरी"}',true,60),
  (NULL,'stop','failed','Not delivered','{"hi": "डिलीवर नहीं हुआ"}',true,70),
  (NULL,'stop','skipped','Skipped / moved','{"hi": "छोड़ा / बदला"}',true,80),
  (NULL,'payment','collected','Collected','{"hi": "वसूल"}',false,10),
  (NULL,'payment','handed_over','Handed over','{"hi": "जमा किया"}',false,20),
  (NULL,'payment','verified','Verified','{"hi": "जाँचा गया"}',true,30),
  (NULL,'payment','bounced','Bounced / reversed','{"hi": "बाउंस / वापस"}',true,40),
  (NULL,'payment','voided','Voided','{"hi": "रद्द"}',true,50),
  (NULL,'cash_handover','open','Open','{"hi": "खुला"}',false,10),
  (NULL,'cash_handover','submitted','Submitted by driver','{"hi": "ड्राइवर ने जमा किया"}',false,20),
  (NULL,'cash_handover','settled','Settled','{"hi": "मिलान पूरा"}',true,30),
  (NULL,'cash_handover','disputed','Short / excess','{"hi": "कम / ज़्यादा"}',false,40),
  (NULL,'plan_run','queued','Queued','{"hi": "कतार में"}',false,10),
  (NULL,'plan_run','running','Running','{"hi": "चल रहा"}',false,20),
  (NULL,'plan_run','done','Ready to review','{"hi": "देखने के लिए तैयार"}',false,30),
  (NULL,'plan_run','applied','Applied','{"hi": "लागू"}',true,40),
  (NULL,'plan_run','failed','Failed','{"hi": "विफल"}',true,50),
  (NULL,'plan_run','discarded','Discarded','{"hi": "हटाया"}',true,60);

INSERT INTO status_transitions (company_id, entity, from_code, to_code, roles) VALUES
  (NULL,'order','new','ready','{dispatcher,admin,system}'),
  (NULL,'order','ready','planned','{system}'),
  (NULL,'order','planned','ready','{dispatcher,admin,system}'),
  (NULL,'order','planned','loaded','{dispatcher,driver,system}'),
  (NULL,'order','loaded','out_for_delivery','{system}'),
  (NULL,'order','out_for_delivery','delivered','{system}'),
  (NULL,'order','out_for_delivery','partially_delivered','{system}'),
  (NULL,'order','out_for_delivery','failed','{system}'),
  (NULL,'order','failed','ready','{dispatcher,admin,system}'),
  (NULL,'order','failed','returned','{dispatcher,admin,system}'),
  (NULL,'order','failed','cancelled','{dispatcher,admin}'),
  (NULL,'order','new','cancelled','{dispatcher,admin}'),
  (NULL,'order','ready','cancelled','{dispatcher,admin}'),
  (NULL,'trip','planned','loading','{dispatcher,driver}'),
  (NULL,'trip','loading','loaded','{dispatcher,driver}'),
  (NULL,'trip','loaded','in_progress','{driver}'),
  (NULL,'trip','in_progress','returning','{driver,system}'),
  (NULL,'trip','returning','completed','{driver,dispatcher}'),
  (NULL,'trip','in_progress','completed','{dispatcher}'),
  (NULL,'trip','completed','closed','{accountant,admin,system}'),
  (NULL,'trip','planned','cancelled','{dispatcher,admin}'),
  (NULL,'stop','planned','en_route','{driver,system}'),
  (NULL,'stop','planned','arrived','{driver}'),
  (NULL,'stop','en_route','arrived','{driver,system}'),
  (NULL,'stop','arrived','unloading','{driver}'),
  (NULL,'stop','unloading','delivered','{driver}'),
  (NULL,'stop','unloading','partially_delivered','{driver}'),
  (NULL,'stop','arrived','failed','{driver}'),
  (NULL,'stop','unloading','failed','{driver}'),
  (NULL,'stop','en_route','failed','{driver}'),
  (NULL,'stop','planned','failed','{driver,dispatcher}'),
  (NULL,'stop','planned','skipped','{dispatcher}'),
  (NULL,'stop','en_route','skipped','{dispatcher}'),
  (NULL,'payment','collected','handed_over','{system}'),
  (NULL,'payment','handed_over','verified','{accountant,admin}'),
  (NULL,'payment','collected','verified','{accountant,admin,system}'),
  (NULL,'payment','verified','bounced','{accountant,admin}'),
  (NULL,'payment','collected','voided','{accountant,admin}'),
  (NULL,'cash_handover','open','submitted','{driver,system}'),
  (NULL,'cash_handover','submitted','settled','{accountant,admin}'),
  (NULL,'cash_handover','submitted','disputed','{accountant,admin}'),
  (NULL,'cash_handover','disputed','settled','{accountant,admin}'),
  (NULL,'plan_run','queued','running','{system}'),
  (NULL,'plan_run','running','done','{system}'),
  (NULL,'plan_run','running','failed','{system}'),
  (NULL,'plan_run','done','applied','{dispatcher,admin}'),
  (NULL,'plan_run','done','discarded','{dispatcher,admin}');

INSERT INTO failure_reasons (company_id, code, label_en, translations, applies_to, default_next_action, requires_photo, requires_note, sort) VALUES
  (NULL,'shop_closed','Shop closed','{"hi": "दुकान बंद"}','stop','retry_today',true,false,10),
  (NULL,'owner_not_available','Owner / receiver not available','{"hi": "मालिक / लेने वाला नहीं है"}','stop','retry_today',false,false,20),
  (NULL,'no_payment','No cash / payment not ready','{"hi": "पैसे तैयार नहीं"}','stop','retry_tomorrow',false,false,30),
  (NULL,'credit_limit','Credit limit exceeded','{"hi": "उधार सीमा पार"}','stop','return_to_depot',false,false,40),
  (NULL,'refused_not_ordered','Refused - did not order','{"hi": "मना किया - ऑर्डर नहीं दिया"}','stop','return_to_depot',false,true,50),
  (NULL,'refused_price','Refused - price / scheme dispute','{"hi": "मना किया - रेट / स्कीम विवाद"}','stop','return_to_depot',false,true,60),
  (NULL,'outlet_not_found','Outlet not found','{"hi": "दुकान नहीं मिली"}','stop','retry_tomorrow',false,true,70),
  (NULL,'no_time','Ran out of time','{"hi": "समय खत्म"}','stop','retry_tomorrow',false,false,80),
  (NULL,'access_blocked','Road blocked / no entry','{"hi": "रास्ता बंद / नो एंट्री"}','stop','retry_tomorrow',true,false,90),
  (NULL,'vehicle_issue','Vehicle breakdown','{"hi": "गाड़ी खराब"}','stop','retry_tomorrow',false,true,100),
  (NULL,'damaged','Damaged','{"hi": "खराब / टूटा"}','order_line','return_to_depot',true,false,110),
  (NULL,'expired','Expired / near expiry','{"hi": "एक्सपायर्ड"}','order_line','return_to_depot',true,false,120),
  (NULL,'wrong_item','Wrong item / short loaded','{"hi": "गलत सामान / कम लोड"}','order_line','return_to_depot',false,true,130),
  (NULL,'refused_item','Refused this item','{"hi": "यह सामान मना किया"}','order_line','return_to_depot',false,false,140);

INSERT INTO payment_types (company_id, code, label_en, translations, is_cash, is_credit, requires_reference, requires_photo, sort) VALUES
  (NULL,'cash','Cash','{"hi": "नकद"}',true,false,false,false,10),
  (NULL,'upi','UPI','{}',false,false,true,true,20),
  (NULL,'cheque','Cheque','{"hi": "चेक"}',false,false,true,true,30),
  (NULL,'credit','Credit (pay later)','{"hi": "उधार"}',false,true,false,false,40),
  (NULL,'bank_transfer','NEFT / RTGS','{"hi": "बैंक ट्रांसफर"}',false,false,true,false,50);
