-- Up Migration
-- F-05: "last used" company per user, and the cross-company membership lookup for login.
ALTER TABLE auth."user"
  ADD COLUMN "lastCompanyId" uuid REFERENCES companies(id) ON DELETE SET NULL;

-- Active memberships of one user across companies (the company picker, X-Company-Id check).
-- SECURITY DEFINER because memberships is RLS-protected per company and a user's companies are, by
-- definition, not known before login. Only the verified session's user id may be passed (F-05).
CREATE FUNCTION app.user_memberships(p_user_id text)
RETURNS TABLE (company_id uuid, company_name text, role text, depot_ids uuid[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT m.company_id, c.name, m.role, m.depot_ids
    FROM public.memberships m JOIN public.companies c ON c.id = m.company_id
   WHERE m.user_id = p_user_id AND m.active
   ORDER BY c.name, m.company_id
$$;
REVOKE ALL ON FUNCTION app.user_memberships(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.user_memberships(text) TO raah_app;
