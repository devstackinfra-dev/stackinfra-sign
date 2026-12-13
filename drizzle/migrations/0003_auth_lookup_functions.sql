REVOKE ALL ON TABLE "auth_rate_limits" FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "auth_rate_limits" TO stacksign_app;
--> statement-breakpoint

-- Role dedicada NOLOGIN, proprietária exclusivamente das funções de lookup pré-contexto
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stacksign_auth_lookup') THEN
    CREATE ROLE stacksign_auth_lookup NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT BYPASSRLS;
  END IF;
END
$$;
--> statement-breakpoint

GRANT USAGE ON SCHEMA public TO stacksign_auth_lookup;
--> statement-breakpoint
GRANT SELECT ON TABLE "tenant_members", "sessions" TO stacksign_auth_lookup;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.auth_resolve_user_memberships(p_user_id uuid)
RETURNS TABLE (
  tenant_id uuid,
  role text,
  status text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT tm.tenant_id, tm.role, tm.status
  FROM public.tenant_members AS tm
  WHERE tm.user_id = p_user_id
    AND tm.status = 'active'
  ORDER BY tm.created_at ASC;
$$;
--> statement-breakpoint

ALTER FUNCTION public.auth_resolve_user_memberships(uuid) OWNER TO stacksign_auth_lookup;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.auth_resolve_user_memberships(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.auth_resolve_user_memberships(uuid) TO stacksign_app;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.auth_lookup_session_by_token_hash(p_token_hash text)
RETURNS TABLE (
  session_id uuid,
  tenant_id uuid,
  user_id uuid,
  expires_at timestamptz,
  revoked_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT s.id AS session_id, s.tenant_id, s.user_id, s.expires_at, s.revoked_at
  FROM public.sessions AS s
  WHERE s.token_hash = p_token_hash
  LIMIT 1;
$$;
--> statement-breakpoint

ALTER FUNCTION public.auth_lookup_session_by_token_hash(text) OWNER TO stacksign_auth_lookup;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.auth_lookup_session_by_token_hash(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.auth_lookup_session_by_token_hash(text) TO stacksign_app;
