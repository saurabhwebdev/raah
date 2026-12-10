-- Up Migration
-- Readable-number triggers, updated_at triggers, row-level security and raah_app grants (all tables above).
-- Derived from docs/build-pack/02-schema.sql (lines 1035-1125 at F-03). Forward-only: see packages/db/README.md.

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
GRANT USAGE ON SCHEMA public, app, auth TO raah_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO raah_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA auth TO raah_app;
REVOKE UPDATE, DELETE ON events FROM raah_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO raah_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO raah_app;
