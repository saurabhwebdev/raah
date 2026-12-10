-- Up Migration
-- Append-only event log with NOTIFY for the live view.
-- Derived from docs/build-pack/02-schema.sql (lines 915-954 at F-03). Forward-only: see packages/db/README.md.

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
