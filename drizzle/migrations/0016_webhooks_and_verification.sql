CREATE TABLE "webhooks" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "url" text NOT NULL,
  "events" text[] DEFAULT '{}' NOT NULL,
  "status" text DEFAULT 'active' NOT NULL,
  "secret_key_version" integer DEFAULT 1 NOT NULL,
  "secret_ciphertext" text NOT NULL,
  "secret_iv" text NOT NULL,
  "secret_auth_tag" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "webhooks_tenant_id_id_unique" UNIQUE ("tenant_id", "id")
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "webhook_id" uuid NOT NULL,
  "event_id" uuid NOT NULL,
  "event_type" text NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "http_status" integer,
  "attempts" integer DEFAULT 1 NOT NULL,
  "last_error" text,
  "delivered_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "verification_records" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "envelope_id" uuid NOT NULL,
  "code" text NOT NULL,
  "envelope_status" text NOT NULL,
  "final_pdf_sha256" text NOT NULL,
  "completed_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "verification_records_code_unique" UNIQUE ("code"),
  CONSTRAINT "verification_records_tenant_envelope_unique" UNIQUE ("tenant_id", "envelope_id")
);
--> statement-breakpoint
ALTER TABLE "webhooks"
  ADD CONSTRAINT "webhooks_tenant_id_tenants_id_fk"
  FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "webhooks"
  ADD CONSTRAINT "webhooks_status_check"
  CHECK (status IN ('active', 'paused', 'revoked'));
--> statement-breakpoint
ALTER TABLE "webhooks"
  ADD CONSTRAINT "webhooks_url_https_check"
  CHECK (url ~ '^https://');
--> statement-breakpoint
ALTER TABLE "webhook_deliveries"
  ADD CONSTRAINT "webhook_deliveries_tenant_id_tenants_id_fk"
  FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "webhook_deliveries"
  ADD CONSTRAINT "webhook_deliveries_tenant_webhook_fk"
  FOREIGN KEY ("tenant_id", "webhook_id") REFERENCES "public"."webhooks"("tenant_id", "id") ON DELETE restrict ON UPDATE restrict;
--> statement-breakpoint
ALTER TABLE "webhook_deliveries"
  ADD CONSTRAINT "webhook_deliveries_status_check"
  CHECK (status IN ('pending', 'delivered', 'failed'));
--> statement-breakpoint
ALTER TABLE "verification_records"
  ADD CONSTRAINT "verification_records_tenant_id_tenants_id_fk"
  FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "verification_records"
  ADD CONSTRAINT "verification_records_tenant_envelope_fk"
  FOREIGN KEY ("tenant_id", "envelope_id") REFERENCES "public"."envelopes"("tenant_id", "id") ON DELETE restrict ON UPDATE restrict;
--> statement-breakpoint
ALTER TABLE "verification_records"
  ADD CONSTRAINT "verification_records_sha256_check"
  CHECK (final_pdf_sha256 ~ '^[a-f0-9]{64}$');
--> statement-breakpoint
CREATE INDEX "webhooks_tenant_status_idx" ON "webhooks" USING btree ("tenant_id", "status");
--> statement-breakpoint
CREATE INDEX "webhook_deliveries_tenant_webhook_created_idx" ON "webhook_deliveries" USING btree ("tenant_id", "webhook_id", "created_at" DESC);
--> statement-breakpoint
CREATE INDEX "verification_records_tenant_envelope_idx" ON "verification_records" USING btree ("tenant_id", "envelope_id");
--> statement-breakpoint
REVOKE ALL ON TABLE "webhooks", "webhook_deliveries", "verification_records" FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "webhooks" TO stacksign_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "webhook_deliveries" TO stacksign_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "verification_records" TO stacksign_app;
--> statement-breakpoint
GRANT SELECT ON TABLE "verification_records" TO stacksign_auth_lookup;
--> statement-breakpoint
ALTER TABLE "webhooks" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "webhooks" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY webhooks_isolation_policy ON "webhooks"
  FOR ALL TO PUBLIC
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY webhook_deliveries_isolation_policy ON "webhook_deliveries"
  FOR ALL TO PUBLIC
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "verification_records" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "verification_records" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY verification_records_isolation_policy ON "verification_records"
  FOR ALL TO PUBLIC
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY verification_records_public_lookup_policy ON "verification_records"
  FOR SELECT TO stacksign_auth_lookup
  USING (code = NULLIF(current_setting('app.lookup_verification_code', true), ''));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.verification_lookup_by_code(p_code text)
RETURNS TABLE (
  code text,
  envelope_status text,
  final_pdf_sha256 text,
  completed_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_code IS NULL OR length(trim(p_code)) < 8 OR length(trim(p_code)) > 64 THEN
    RETURN;
  END IF;

  PERFORM set_config('app.lookup_verification_code', trim(p_code), true);

  RETURN QUERY
  SELECT vr.code, vr.envelope_status, vr.final_pdf_sha256, vr.completed_at
  FROM public.verification_records AS vr
  WHERE vr.code = trim(p_code)
  LIMIT 1;

  PERFORM set_config('app.lookup_verification_code', '', true);
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('app.lookup_verification_code', '', true);
    RAISE;
END;
$$;
--> statement-breakpoint
ALTER FUNCTION public.verification_lookup_by_code(text) OWNER TO stacksign_auth_lookup;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.verification_lookup_by_code(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.verification_lookup_by_code(text) TO stacksign_app;
