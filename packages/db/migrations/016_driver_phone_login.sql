-- Up Migration
-- F-06: driver phone-OTP login. Better Auth runs as raah_auth, which cannot see tenant tables (RLS, F-04b), so the
-- two things it needs from `drivers` are narrow SECURITY DEFINER functions (same pattern as app.user_memberships).

-- Digits-only form used to compare numbers. A bare 10-digit number WITHOUT a leading '+' (how distributors type
-- Indian numbers) is treated as +91. A '+' number is already international and is never rewritten, so +6591234567
-- (Singapore) cannot match an Indian driver's 6591234567.
CREATE FUNCTION app.phone_digits(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE WHEN p !~ '^\s*\+' AND length(regexp_replace(p, '\D', '', 'g')) = 10 THEN '91' ELSE '' END
         || regexp_replace(p, '\D', '', 'g')
$$;

CREATE INDEX drivers_phone_digits_idx ON public.drivers (app.phone_digits(phone)) WHERE active;

-- Can this number log in? True only when an ACTIVE driver has it. Returns nothing else (no enumeration of data).
CREATE FUNCTION app.driver_phone_allowed(p_phone text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM public.drivers d
                  WHERE d.active AND app.phone_digits(d.phone) = app.phone_digits(p_phone))
$$;

-- After a verified OTP: link every active driver row with that number to the user, make sure the user has an
-- active `driver` membership in each of those companies (an existing membership of any role is left alone), and
-- write one event per newly linked driver. Idempotent: later logins change nothing.
CREATE FUNCTION app.link_driver_user(p_phone text, p_user_id text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE r record; n integer := 0;
BEGIN
  FOR r IN SELECT d.id, d.company_id, d.name, d.user_id FROM public.drivers d
            WHERE d.active AND app.phone_digits(d.phone) = app.phone_digits(p_phone)
              AND (d.user_id IS NULL OR d.user_id = p_user_id)
            ORDER BY d.company_id, d.id FOR UPDATE
  LOOP
    n := n + 1;
    INSERT INTO public.memberships (company_id, user_id, role) VALUES (r.company_id, p_user_id, 'driver')
      ON CONFLICT (company_id, user_id) DO NOTHING;
    IF r.user_id IS NULL THEN
      UPDATE public.drivers SET user_id = p_user_id WHERE id = r.id;
      UPDATE auth."user" SET name = r.name WHERE id = p_user_id AND name = p_phone;
      INSERT INTO public.events (company_id, actor_type, actor_id, entity_type, entity_id, event_type, data)
        VALUES (r.company_id, 'driver', r.id::text, 'driver', r.id, 'driver.user_linked',
                jsonb_build_object('user_id', p_user_id));
    END IF;
  END LOOP;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION app.driver_phone_allowed(text), app.link_driver_user(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.driver_phone_allowed(text), app.link_driver_user(text, text) TO raah_auth;
GRANT USAGE ON SCHEMA app TO raah_auth;
-- Note: PUBLIC keeps its default EXECUTE on the other app.* functions (company_id(), trigger functions), so raah_auth
-- can call those too; none is SECURITY DEFINER. Only the two functions above are granted to it explicitly.
