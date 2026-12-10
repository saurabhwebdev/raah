-- Schema tests for docs/build-pack/02-schema.sql.
-- Run against a FRESH database after applying the schema, as a superuser/owner:
--   psql -v ON_ERROR_STOP=1 -f docs/build-pack/02-schema.sql
--   psql -v ON_ERROR_STOP=1 -f tests/schema/schema_test.sql
-- Every check raises an exception on failure, so ON_ERROR_STOP makes psql exit non-zero.
\set ON_ERROR_STOP 1

INSERT INTO companies (id, code, name) VALUES
  ('11111111-1111-1111-1111-111111111111', 'acme', 'Acme Distributors'),
  ('22222222-2222-2222-2222-222222222222', 'beta', 'Beta Traders');

-- ---------------------------------------------------------------- company A, as the app role
SET ROLE raah_app;
SELECT set_config('app.company_id', '11111111-1111-1111-1111-111111111111', false);

INSERT INTO depots (company_id, code, name, location)
VALUES ('11111111-1111-1111-1111-111111111111', 'HDP', 'Hadapsar', ST_GeogFromText('POINT(73.935 18.503)'));
INSERT INTO outlets (company_id, name, location, depot_id)
SELECT '11111111-1111-1111-1111-111111111111', 'Shree Ganesh Kirana', ST_GeogFromText('POINT(73.85 18.52)'), id FROM depots;
INSERT INTO outlets (company_id, name, location)
VALUES ('11111111-1111-1111-1111-111111111111', 'Om Sai Medical', ST_GeogFromText('POINT(73.86 18.51)'));
INSERT INTO items (company_id, sku, name, price_paise, gst_rate)
VALUES ('11111111-1111-1111-1111-111111111111', 'SKU1', 'Biscuits 100g', 1000, 18);
INSERT INTO orders (company_id, outlet_id, depot_id, delivery_date, total_paise)
SELECT '11111111-1111-1111-1111-111111111111', o.id, d.id, '2026-12-11', 125000
FROM outlets o, depots d WHERE o.name LIKE 'Shree%';
INSERT INTO order_lines (company_id, order_id, line_no, item_id, qty_ordered, unit_price_paise, line_total_paise)
SELECT '11111111-1111-1111-1111-111111111111', o.id, 1, i.id, 10, 1000, 10000 FROM orders o, items i;
INSERT INTO events (company_id, actor_type, entity_type, entity_id, event_type)
SELECT company_id, 'system', 'order', id, 'order.created' FROM orders;
INSERT INTO vehicles (company_id, registration_no, model, capacity_crates, capacity_kg, depot_id)
SELECT '11111111-1111-1111-1111-111111111111', 'MH12AB1234', 'Tata Ace', 60, 750, id FROM depots;
INSERT INTO restricted_zones (company_id, name, area, vehicle_classes, time_bands)
VALUES ('11111111-1111-1111-1111-111111111111', 'Peth area morning no-entry',
        ST_GeogFromText('MULTIPOLYGON(((73.85 18.51,73.86 18.51,73.86 18.52,73.85 18.52,73.85 18.51)))'),
        '{mcv,hcv}', '[{"from":"08:00","to":"11:00"}]');
INSERT INTO depot_holidays (company_id, depot_id, holiday_date, name)
SELECT '11111111-1111-1111-1111-111111111111', id, '2026-11-08', 'Diwali' FROM depots;

DO $$
BEGIN
  ASSERT (SELECT number FROM depots) = 'DEP-000001', 'depot number';
  ASSERT (SELECT array_agg(number ORDER BY number) FROM outlets) = '{OUT-000001,OUT-000002}', 'outlet numbers';
  ASSERT (SELECT number FROM orders) = 'ORD-000001', 'order number';
  ASSERT (SELECT status FROM orders) = 'new', 'order default status';
  ASSERT (SELECT number FROM restricted_zones) = 'RZN-000001', 'restricted zone number';
  ASSERT (SELECT count(*) FROM outlets o, depots d WHERE ST_DWithin(o.location, d.location, 10000)) = 2, 'geo query';
  ASSERT (SELECT count(*) FROM failure_reasons WHERE company_id IS NULL) = 14, 'global failure reasons visible';
  ASSERT (SELECT translations->>'hi' FROM failure_reasons WHERE code = 'shop_closed') = 'दुकान बंद', 'translations jsonb';
  ASSERT (SELECT working_days FROM depots) = '{1,2,3,4,5,6}', 'default working days';
END $$;

-- multi-trip: 2nd trip of the same van later in the day is fine, overlapping trips are not
INSERT INTO trips (company_id, depot_id, vehicle_id, trip_date, trip_seq, planned_start, planned_end)
SELECT '11111111-1111-1111-1111-111111111111', d.id, v.id, '2026-12-11', 1, '2026-12-11 08:30+05:30', '2026-12-11 13:30+05:30'
FROM depots d, vehicles v;
INSERT INTO trips (company_id, depot_id, vehicle_id, trip_date, trip_seq, planned_start, planned_end)
SELECT '11111111-1111-1111-1111-111111111111', d.id, v.id, '2026-12-11', 2, '2026-12-11 14:00+05:30', '2026-12-11 18:40+05:30'
FROM depots d, vehicles v;
DO $$
BEGIN
  BEGIN
    INSERT INTO trips (company_id, depot_id, vehicle_id, trip_date, trip_seq, planned_start, planned_end)
    SELECT '11111111-1111-1111-1111-111111111111', d.id, v.id, '2026-12-11', 3, '2026-12-11 18:00+05:30', '2026-12-11 19:00+05:30'
    FROM depots d, vehicles v;
    RAISE EXCEPTION 'FAIL: overlapping trips for one van were allowed';
  EXCEPTION WHEN exclusion_violation THEN NULL;
  END;
  ASSERT (SELECT count(*) FROM trips) = 2, 'two trips for one van';
END $$;

-- ---------------------------------------------------------------- company B sees nothing of A
SELECT set_config('app.company_id', '22222222-2222-2222-2222-222222222222', false);
DO $$
BEGIN
  ASSERT (SELECT count(*) FROM outlets) = 0, 'B sees A outlets';
  ASSERT (SELECT count(*) FROM orders) = 0, 'B sees A orders';
  ASSERT (SELECT count(*) FROM order_lines) = 0, 'B sees A order lines';
  ASSERT (SELECT count(*) FROM events) = 0, 'B sees A events';
  ASSERT (SELECT count(*) FROM trips) = 0, 'B sees A trips';
  ASSERT (SELECT count(*) FROM restricted_zones) = 0, 'B sees A restricted zones';
  ASSERT (SELECT count(*) FROM companies) = 1, 'B sees other companies';
  ASSERT (SELECT count(*) FROM payment_types) = 5, 'B sees global payment types';
END $$;
INSERT INTO outlets (company_id, name) VALUES ('22222222-2222-2222-2222-222222222222', 'Beta Shop');
DO $$
BEGIN
  ASSERT (SELECT number FROM outlets) = 'OUT-000001', 'numbering is per company';
  -- writing a row for another company must fail
  BEGIN
    INSERT INTO outlets (company_id, name) VALUES ('11111111-1111-1111-1111-111111111111', 'Sneaky');
    RAISE EXCEPTION 'FAIL: cross-tenant insert allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL;   -- RLS violation
  END;
  -- moving own row to another company must fail
  BEGIN
    UPDATE outlets SET company_id = '11111111-1111-1111-1111-111111111111';
    RAISE EXCEPTION 'FAIL: cross-tenant update allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- the app role cannot edit events
  BEGIN
    UPDATE events SET event_type = 'x';
    RAISE EXCEPTION 'FAIL: app role updated events';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;

-- ---------------------------------------------------------------- no tenant set: nothing visible
SELECT set_config('app.company_id', '', false);
DO $$
BEGIN
  ASSERT (SELECT count(*) FROM outlets) = 0, 'rows visible without tenant';
  ASSERT (SELECT count(*) FROM companies) = 0, 'companies visible without tenant';
END $$;

-- ---------------------------------------------------------------- owner-level checks
RESET ROLE;
DO $$
BEGIN
  BEGIN
    UPDATE events SET event_type = 'x';
    RAISE EXCEPTION 'FAIL: events updated';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%append-only%' THEN RAISE; END IF;
  END;
  BEGIN
    DELETE FROM events;
    RAISE EXCEPTION 'FAIL: events deleted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%append-only%' THEN RAISE; END IF;
  END;
  BEGIN
    INSERT INTO companies (code, name, gstin) VALUES ('zz', 'Z', 'BAD');
    RAISE EXCEPTION 'FAIL: bad GSTIN accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO trips (company_id, depot_id, vehicle_id, trip_date, trip_seq)
    SELECT company_id, depot_id, id, '2026-12-12', 7 FROM vehicles LIMIT 1;
    RAISE EXCEPTION 'FAIL: trip_seq 7 accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;

UPDATE outlets SET name = name || '!' WHERE name = 'Om Sai Medical';
DO $$
BEGIN
  ASSERT (SELECT updated_at > created_at FROM outlets WHERE name = 'Om Sai Medical!'), 'updated_at trigger';
  ASSERT (SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'spatial_ref_sys' AND NOT rowsecurity) = 0,
         'every public table has RLS enabled';
END $$;

-- F-05: app.user_memberships (SECURITY DEFINER) and auth."user"."lastCompanyId"
INSERT INTO companies (id, code, name) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000a1', 'f05-a', 'F05 A'), ('aaaaaaaa-0000-4000-8000-0000000000b2', 'f05-b', 'F05 B');
INSERT INTO auth."user" (id, name, email) VALUES ('f05-u1', 'u1', 'f05u1@x.test'), ('f05-u2', 'u2', 'f05u2@x.test');
INSERT INTO memberships (company_id, user_id, role, active) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000a1', 'f05-u1', 'admin', true),
  ('aaaaaaaa-0000-4000-8000-0000000000b2', 'f05-u1', 'viewer', true),
  ('aaaaaaaa-0000-4000-8000-0000000000b2', 'f05-u2', 'admin', false);
UPDATE auth."user" SET "lastCompanyId" = 'aaaaaaaa-0000-4000-8000-0000000000b2' WHERE id = 'f05-u1';
SET ROLE raah_app;
RESET app.company_id;
DO $$
BEGIN
  ASSERT (SELECT count(*) FROM app.user_memberships('f05-u1')) = 2, 'user_memberships: both companies, no tenant set';
  ASSERT (SELECT array_agg(role ORDER BY role) FROM app.user_memberships('f05-u1')) = ARRAY['admin','viewer'], 'user_memberships roles';
  ASSERT (SELECT count(*) FROM app.user_memberships('f05-u2')) = 0, 'user_memberships: inactive memberships excluded';
  ASSERT (SELECT count(*) FROM app.user_memberships('no-such-user')) = 0, 'user_memberships: unknown user';
END $$;
RESET ROLE;
DO $$
BEGIN
  ASSERT NOT has_function_privilege('public', 'app.user_memberships(text)', 'EXECUTE'), 'PUBLIC cannot execute user_memberships';
  ASSERT has_function_privilege('raah_app', 'app.user_memberships(text)', 'EXECUTE'), 'raah_app can execute user_memberships';
  ASSERT (SELECT prosecdef FROM pg_proc WHERE oid = 'app.user_memberships(text)'::regprocedure), 'user_memberships is SECURITY DEFINER';
END $$;
DELETE FROM memberships WHERE user_id IN ('f05-u1', 'f05-u2');
DELETE FROM companies WHERE id = 'aaaaaaaa-0000-4000-8000-0000000000b2';
DO $$
BEGIN
  ASSERT (SELECT "lastCompanyId" IS NULL FROM auth."user" WHERE id = 'f05-u1'), 'deleting a company clears lastCompanyId';
END $$;
DELETE FROM companies WHERE id = 'aaaaaaaa-0000-4000-8000-0000000000a1';
DELETE FROM auth."user" WHERE id IN ('f05-u1', 'f05-u2');

-- ---------------------------------------------------------------- auth schema: raah_auth only (F-04b)
DO $$
BEGIN
  ASSERT NOT has_schema_privilege('raah_app', 'auth', 'USAGE,CREATE'), 'raah_app has no access to schema auth';
  ASSERT (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'auth' AND c.relkind = 'r'
             AND (has_table_privilege('raah_app', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                  OR has_any_column_privilege('raah_app', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))) = 0,
         'raah_app has no privilege on any auth table';
  ASSERT (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'auth' AND c.relkind = 'r'
             AND has_table_privilege('raah_auth', c.oid, 'SELECT,INSERT,UPDATE,DELETE')
             AND NOT has_table_privilege('raah_auth', c.oid, 'TRUNCATE')) = 4,
         'raah_auth has DML (no TRUNCATE) on the 4 auth tables';
  ASSERT NOT has_table_privilege('raah_auth', 'public.outlets', 'SELECT'), 'raah_auth cannot read tenant tables';
  ASSERT (SELECT NOT rolsuper AND NOT rolbypassrls FROM pg_roles WHERE rolname = 'raah_auth'), 'raah_auth is unprivileged';
END $$;

SET ROLE raah_app;
DO $$
BEGIN
  BEGIN
    PERFORM count(*) FROM auth.session;
    RAISE EXCEPTION 'FAIL: raah_app read auth.session';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;

-- F-06: driver phone login functions (SECURITY DEFINER, raah_auth only)
INSERT INTO companies (id, code, name) VALUES ('aaaaaaaa-0000-4000-8000-0000000000c1', 'f06-a', 'F06 A');
INSERT INTO depots (id, company_id, number, code, name, location) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000d1', 'aaaaaaaa-0000-4000-8000-0000000000c1', 'DEP-1', 'f06', 'F06 depot',
   ST_SetSRID(ST_MakePoint(73.85, 18.52), 4326)::geography);
INSERT INTO drivers (company_id, depot_id, number, name, phone, active) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000c1', 'aaaaaaaa-0000-4000-8000-0000000000d1', 'DRV-1', 'F06 Driver', '+919811111111', true),
  ('aaaaaaaa-0000-4000-8000-0000000000c1', 'aaaaaaaa-0000-4000-8000-0000000000d1', 'DRV-2', 'F06 Off', '+919822222222', false);
INSERT INTO drivers (company_id, depot_id, number, name, phone, active) VALUES
  ('aaaaaaaa-0000-4000-8000-0000000000c1', 'aaaaaaaa-0000-4000-8000-0000000000d1', 'DRV-3', 'F06 Ten', '9844444444', true);
INSERT INTO auth."user" (id, name, email) VALUES ('f06-u1', '+919811111111', 'f06u1@x.test'),
  ('f06-u3', '+919844444444', 'f06u3@x.test');
DO $$
BEGIN
  ASSERT app.driver_phone_allowed('+919811111111'), 'active driver number allowed';
  ASSERT NOT app.driver_phone_allowed('+919822222222'), 'inactive driver refused';
  ASSERT NOT app.driver_phone_allowed('+919833333333'), 'unknown number refused';
  ASSERT app.phone_digits('9811111111') = '919811111111', 'bare 10 digits are Indian';
  ASSERT app.phone_digits('+919811111111') = '919811111111', 'E.164 unchanged';
  ASSERT app.phone_digits('+6591234567') = '6591234567', '+ numbers are never rewritten';
  ASSERT NOT app.driver_phone_allowed('+6591234567'), 'foreign 10-digit number does not alias a driver';
  ASSERT NOT app.driver_phone_allowed('+9811111111'), '+ and 10 digits does not alias +91';
  ASSERT app.driver_phone_allowed('+919844444444'), 'driver stored as 10 digits is allowed with +91';
  ASSERT app.link_driver_user('+6544444444', 'f06-u3') = 0, 'foreign number links nothing';
  ASSERT app.link_driver_user('+919844444444', 'f06-u3') = 1, '10-digit stored driver links with +91';
  ASSERT app.link_driver_user('+919811111111', 'f06-u1') = 1, 'link returns one driver';
  ASSERT app.link_driver_user('+919811111111', 'f06-u1') = 1, 'link is idempotent';
  ASSERT has_function_privilege('raah_auth', 'app.link_driver_user(text,text)', 'EXECUTE'), 'raah_auth can link drivers';
  ASSERT NOT has_function_privilege('public', 'app.link_driver_user(text,text)', 'EXECUTE'), 'PUBLIC cannot link drivers';
END $$;
DO $$
BEGIN
  ASSERT (SELECT user_id FROM drivers WHERE phone = '+919811111111') = 'f06-u1', 'driver linked to user';
  ASSERT (SELECT count(*) FROM memberships WHERE user_id = 'f06-u1' AND role = 'driver' AND active) = 1, 'one driver membership';
  ASSERT (SELECT count(*) FROM events WHERE event_type = 'driver.user_linked') = 2, 'one link event per linked driver';
  ASSERT NOT has_function_privilege('raah_app', 'app.link_driver_user(text,text)', 'EXECUTE'), 'raah_app cannot link drivers';
END $$;
SELECT 'schema tests passed' AS result;
