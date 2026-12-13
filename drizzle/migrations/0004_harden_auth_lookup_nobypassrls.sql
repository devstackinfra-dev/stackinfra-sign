-- Remove BYPASSRLS da role dedicada stacksign_auth_lookup
ALTER ROLE stacksign_auth_lookup WITH NOBYPASSRLS;
--> statement-breakpoint

-- Políticas RLS específicas e exclusivas TO stacksign_auth_lookup (sem alterar as políticas existentes TO PUBLIC)
DROP POLICY IF EXISTS tenant_members_auth_lookup_policy ON "tenant_members";
--> statement-breakpoint
CREATE POLICY tenant_members_auth_lookup_policy ON "tenant_members"
  FOR SELECT
  TO stacksign_auth_lookup
  USING (
    user_id = NULLIF(current_setting('app.lookup_user_id', true), '')::uuid
    AND status = 'active'
  );
--> statement-breakpoint

DROP POLICY IF EXISTS sessions_auth_lookup_policy ON "sessions";
--> statement-breakpoint
CREATE POLICY sessions_auth_lookup_policy ON "sessions"
  FOR SELECT
  TO stacksign_auth_lookup
  USING (
    token_hash = NULLIF(current_setting('app.lookup_token_hash', true), '')
  );
--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.auth_resolve_user_memberships(p_user_id uuid)
RETURNS TABLE (
  tenant_id uuid,
  role text,
  status text
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM set_config('app.lookup_user_id', p_user_id::text, true);

  RETURN QUERY
  SELECT tm.tenant_id, tm.role, tm.status
  FROM public.tenant_members AS tm
  WHERE tm.user_id = p_user_id
    AND tm.status = 'active'
  ORDER BY tm.created_at ASC;

  PERFORM set_config('app.lookup_user_id', '', true);
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('app.lookup_user_id', '', true);
    RAISE;
END;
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
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM set_config('app.lookup_token_hash', p_token_hash, true);

  RETURN QUERY
  SELECT s.id AS session_id, s.tenant_id, s.user_id, s.expires_at, s.revoked_at
  FROM public.sessions AS s
  WHERE s.token_hash = p_token_hash
  LIMIT 1;

  PERFORM set_config('app.lookup_token_hash', '', true);
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('app.lookup_token_hash', '', true);
    RAISE;
END;
$$;
--> statement-breakpoint

ALTER FUNCTION public.auth_lookup_session_by_token_hash(text) OWNER TO stacksign_auth_lookup;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.auth_lookup_session_by_token_hash(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.auth_lookup_session_by_token_hash(text) TO stacksign_app;
