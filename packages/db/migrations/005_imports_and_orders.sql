-- Up Migration
-- Import batches, orders and order lines.
-- Derived from docs/build-pack/02-schema.sql (lines 473-551 at F-03). Forward-only: see packages/db/README.md.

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
