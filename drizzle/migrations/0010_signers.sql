CREATE TABLE "signers" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "envelope_id" uuid NOT NULL,
  "name" text NOT NULL,
  "email_normalized" text NOT NULL,
  "auth_method" text DEFAULT 'email_otp' NOT NULL,
  "order_index" integer NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "access_token_hash" text,
  "token_expires_at" timestamp with time zone,
  "invited_at" timestamp with time zone,
  "viewed_at" timestamp with time zone,
  "authenticated_at" timestamp with time zone,
  "signed_at" timestamp with time zone,
  "rejected_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "signers_tenant_id_id_unique" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "signers_tenant_envelope_id_unique" UNIQUE ("tenant_id", "envelope_id", "id"),
  CONSTRAINT "signers_tenant_envelope_order_unique" UNIQUE ("tenant_id", "envelope_id", "order_index"),
  CONSTRAINT "signers_tenant_envelope_email_unique" UNIQUE ("tenant_id", "envelope_id", "email_normalized")
);
--> statement-breakpoint
ALTER TABLE "signers"
  ADD CONSTRAINT "signers_tenant_id_tenants_id_fk"
  FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "signers"
  ADD CONSTRAINT "signers_tenant_envelope_fk"
  FOREIGN KEY ("tenant_id", "envelope_id") REFERENCES "public"."envelopes"("tenant_id", "id") ON DELETE restrict ON UPDATE restrict;
--> statement-breakpoint
ALTER TABLE "signers"
  ADD CONSTRAINT "signers_name_check"
  CHECK (length(trim(name)) > 0 AND length(name) <= 200);
--> statement-breakpoint
ALTER TABLE "signers"
  ADD CONSTRAINT "signers_email_normalized_check"
  CHECK (email_normalized = lower(trim(email_normalized)) AND position('@' in email_normalized) > 1);
--> statement-breakpoint
ALTER TABLE "signers"
  ADD CONSTRAINT "signers_auth_method_check"
  CHECK (auth_method IN ('email_otp'));
--> statement-breakpoint
ALTER TABLE "signers"
  ADD CONSTRAINT "signers_order_index_check"
  CHECK (order_index >= 1);
--> statement-breakpoint
ALTER TABLE "signers"
  ADD CONSTRAINT "signers_status_check"
  CHECK (status IN ('pending', 'invited', 'viewed', 'authenticated', 'signed', 'rejected', 'expired'));
--> statement-breakpoint
ALTER TABLE "signers"
  ADD CONSTRAINT "signers_access_token_hash_format_check"
  CHECK (access_token_hash IS NULL OR access_token_hash ~ '^[a-f0-9]{64}$');
--> statement-breakpoint
ALTER TABLE "signers"
  ADD CONSTRAINT "signers_token_expiry_consistency_check"
  CHECK ((access_token_hash IS NULL) = (token_expires_at IS NULL));
--> statement-breakpoint
CREATE UNIQUE INDEX "signers_access_token_hash_uidx" ON "signers" USING btree ("access_token_hash") WHERE access_token_hash IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "signers_tenant_envelope_status_idx" ON "signers" USING btree ("tenant_id", "envelope_id", "status");
--> statement-breakpoint
REVOKE ALL ON TABLE "signers" FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "signers" TO stacksign_app;
--> statement-breakpoint
GRANT SELECT ON TABLE "signers" TO stacksign_auth_lookup;
--> statement-breakpoint
ALTER TABLE "signers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "signers" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS signers_isolation_policy ON "signers";
--> statement-breakpoint
CREATE POLICY signers_isolation_policy ON "signers"
  FOR ALL
  TO PUBLIC
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS signers_auth_lookup_policy ON "signers";
--> statement-breakpoint
CREATE POLICY signers_auth_lookup_policy ON "signers"
  FOR SELECT
  TO stacksign_auth_lookup
  USING (
    access_token_hash IS NOT NULL
    AND access_token_hash = NULLIF(current_setting('app.lookup_signer_token_hash', true), '')
  );
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.signing_lookup_signer_by_token_hash(p_token_hash text)
RETURNS TABLE (
  signer_id uuid,
  envelope_id uuid,
  tenant_id uuid,
  status text,
  token_expires_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RETURN;
  END IF;

  PERFORM set_config('app.lookup_signer_token_hash', p_token_hash, true);

  RETURN QUERY
  SELECT s.id AS signer_id, s.envelope_id, s.tenant_id, s.status, s.token_expires_at
  FROM public.signers AS s
  WHERE s.access_token_hash = p_token_hash
  LIMIT 1;

  PERFORM set_config('app.lookup_signer_token_hash', '', true);
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('app.lookup_signer_token_hash', '', true);
    RAISE;
END;
$$;
--> statement-breakpoint
ALTER FUNCTION public.signing_lookup_signer_by_token_hash(text) OWNER TO stacksign_auth_lookup;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.signing_lookup_signer_by_token_hash(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.signing_lookup_signer_by_token_hash(text) TO stacksign_app;
