-- Up Migration
-- Master data: depots, zones, holidays, restricted zones, outlets, items, vehicles, drivers.
-- Derived from docs/build-pack/02-schema.sql (lines 278-471 at F-03). Forward-only: see packages/db/README.md.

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
