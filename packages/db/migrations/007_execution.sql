-- Up Migration
-- Execution: trips, stops, stop orders, attempts, proofs, returns, crate movements.
-- Derived from docs/build-pack/02-schema.sql (lines 603-761 at F-03). Forward-only: see packages/db/README.md.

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
