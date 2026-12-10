-- Up Migration
-- Learned traffic observations and cells; GPS pings and daily tracks.
-- Derived from docs/build-pack/02-schema.sql (lines 840-913 at F-03). Forward-only: see packages/db/README.md.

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
