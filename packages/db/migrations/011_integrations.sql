-- Up Migration
-- Integrations: API keys, webhooks, idempotency keys, outbound notifications.
-- Derived from docs/build-pack/02-schema.sql (lines 956-1033 at F-03). Forward-only: see packages/db/README.md.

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
