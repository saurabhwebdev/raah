-- Up Migration
-- Plan runs and the OSRM matrix cache.
-- Derived from docs/build-pack/02-schema.sql (lines 553-601 at F-03). Forward-only: see packages/db/README.md.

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
