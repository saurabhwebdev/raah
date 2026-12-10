-- Agent Office: activity of the Raah agent team. Separate schema; no tenant data.
CREATE SCHEMA IF NOT EXISTS office;

CREATE TABLE IF NOT EXISTS office.events (
  id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts       timestamptz NOT NULL DEFAULT now(),
  role     text NOT NULL,
  session  text,
  kind     text NOT NULL,          -- hook event name or github/demo kind
  tool     text,
  file     text,
  ticket   text,
  branch   text,
  summary  text NOT NULL DEFAULT '',
  demo     boolean NOT NULL DEFAULT false,
  data     jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS office_events_ts_idx ON office.events (ts DESC);
CREATE INDEX IF NOT EXISTS office_events_role_idx ON office.events (role, ts DESC);
