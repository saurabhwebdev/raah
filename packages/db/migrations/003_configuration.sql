-- Up Migration
-- Configuration tables: statuses, transitions, failure reasons, payment types, imports, settings, secrets, traffic profiles.
-- Derived from docs/build-pack/02-schema.sql (lines 164-276 at F-03). Forward-only: see packages/db/README.md.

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
