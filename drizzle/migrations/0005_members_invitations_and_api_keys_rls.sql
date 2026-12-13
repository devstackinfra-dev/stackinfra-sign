CREATE TABLE "tenant_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"email_normalized" text NOT NULL,
	"role" text NOT NULL,
	"invited_by_user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_invitations_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "email_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tenant_invitations" ADD CONSTRAINT "tenant_invitations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_invitations" ADD CONSTRAINT "tenant_invitations_invited_by_user_id_users_id_fk" FOREIGN KEY ("invited_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tenant_invitations_tenant_status_idx" ON "tenant_invitations" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE INDEX "tenant_invitations_tenant_email_idx" ON "tenant_invitations" USING btree ("tenant_id","email_normalized");--> statement-breakpoint

-- Impede no próprio banco qualquer convite direto com papel owner
ALTER TABLE "tenant_invitations" ADD CONSTRAINT "tenant_invitations_role_check" CHECK (role IN ('admin', 'member', 'viewer'));--> statement-breakpoint

-- Permissões mínimas para aplicação e role de lookup
REVOKE ALL ON TABLE "tenant_invitations" FROM PUBLIC;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "tenant_invitations" TO stacksign_app;--> statement-breakpoint
GRANT SELECT ON TABLE "tenant_invitations", "api_keys" TO stacksign_auth_lookup;--> statement-breakpoint

-- RLS (ENABLE + FORCE) em tenant_invitations
ALTER TABLE "tenant_invitations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tenant_invitations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

DROP POLICY IF EXISTS tenant_invitations_isolation_policy ON "tenant_invitations";--> statement-breakpoint
CREATE POLICY tenant_invitations_isolation_policy ON "tenant_invitations"
  FOR ALL
  TO PUBLIC
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

-- Políticas exclusivas de lookup (NOBYPASSRLS) para stacksign_auth_lookup
DROP POLICY IF EXISTS tenant_invitations_auth_lookup_policy ON "tenant_invitations";--> statement-breakpoint
CREATE POLICY tenant_invitations_auth_lookup_policy ON "tenant_invitations"
  FOR SELECT
  TO stacksign_auth_lookup
  USING (
    token_hash = NULLIF(current_setting('app.lookup_invite_token_hash', true), '')
  );--> statement-breakpoint

DROP POLICY IF EXISTS api_keys_auth_lookup_policy ON "api_keys";--> statement-breakpoint
CREATE POLICY api_keys_auth_lookup_policy ON "api_keys"
  FOR SELECT
  TO stacksign_auth_lookup
  USING (
    secret_hash = NULLIF(current_setting('app.lookup_api_key_hash', true), '')
  );--> statement-breakpoint

-- Função controlada para lookup de convite por hash do token
CREATE OR REPLACE FUNCTION public.auth_lookup_invitation_by_token_hash(p_token_hash text)
RETURNS TABLE (
  invitation_id uuid,
  tenant_id uuid,
  email_normalized text,
  role text,
  status text,
  expires_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM set_config('app.lookup_invite_token_hash', p_token_hash, true);

  RETURN QUERY
  SELECT ti.id AS invitation_id, ti.tenant_id, ti.email_normalized, ti.role, ti.status, ti.expires_at
  FROM public.tenant_invitations AS ti
  WHERE ti.token_hash = p_token_hash
  LIMIT 1;

  PERFORM set_config('app.lookup_invite_token_hash', '', true);
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('app.lookup_invite_token_hash', '', true);
    RAISE;
END;
$$;--> statement-breakpoint

ALTER FUNCTION public.auth_lookup_invitation_by_token_hash(text) OWNER TO stacksign_auth_lookup;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.auth_lookup_invitation_by_token_hash(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.auth_lookup_invitation_by_token_hash(text) TO stacksign_app;--> statement-breakpoint

-- Função controlada para lookup de API key por hash do segredo completo
CREATE OR REPLACE FUNCTION public.auth_lookup_api_key_by_secret_hash(p_secret_hash text)
RETURNS TABLE (
  api_key_id uuid,
  tenant_id uuid,
  key_prefix text,
  scopes text[],
  expires_at timestamptz,
  revoked_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM set_config('app.lookup_api_key_hash', p_secret_hash, true);

  RETURN QUERY
  SELECT ak.id AS api_key_id, ak.tenant_id, ak.key_prefix, ak.scopes, ak.expires_at, ak.revoked_at
  FROM public.api_keys AS ak
  WHERE ak.secret_hash = p_secret_hash
  LIMIT 1;

  PERFORM set_config('app.lookup_api_key_hash', '', true);
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('app.lookup_api_key_hash', '', true);
    RAISE;
END;
$$;--> statement-breakpoint

ALTER FUNCTION public.auth_lookup_api_key_by_secret_hash(text) OWNER TO stacksign_auth_lookup;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.auth_lookup_api_key_by_secret_hash(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.auth_lookup_api_key_by_secret_hash(text) TO stacksign_app;