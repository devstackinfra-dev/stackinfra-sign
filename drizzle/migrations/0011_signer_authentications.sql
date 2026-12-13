CREATE TABLE "signer_authentications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "envelope_id" uuid NOT NULL,
  "signer_id" uuid NOT NULL,
  "method" text DEFAULT 'email_otp' NOT NULL,
  "challenge_hash" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "max_attempts" integer DEFAULT 5 NOT NULL,
  "consumed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "signer_authentications"
  ADD CONSTRAINT "signer_authentications_tenant_id_tenants_id_fk"
  FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "signer_authentications"
  ADD CONSTRAINT "signer_authentications_tenant_envelope_signer_fk"
  FOREIGN KEY ("tenant_id", "envelope_id", "signer_id")
  REFERENCES "public"."signers"("tenant_id", "envelope_id", "id") ON DELETE restrict ON UPDATE restrict;
--> statement-breakpoint
ALTER TABLE "signer_authentications"
  ADD CONSTRAINT "signer_authentications_method_check"
  CHECK (method IN ('email_otp'));
--> statement-breakpoint
ALTER TABLE "signer_authentications"
  ADD CONSTRAINT "signer_authentications_challenge_hash_check"
  CHECK (challenge_hash ~ '^[a-f0-9]{64}$');
--> statement-breakpoint
ALTER TABLE "signer_authentications"
  ADD CONSTRAINT "signer_authentications_expires_check"
  CHECK (expires_at > created_at);
--> statement-breakpoint
ALTER TABLE "signer_authentications"
  ADD CONSTRAINT "signer_authentications_attempts_check"
  CHECK (attempts >= 0 AND max_attempts > 0 AND attempts <= max_attempts);
--> statement-breakpoint
CREATE INDEX "signer_auth_tenant_signer_created_idx" ON "signer_authentications" USING btree ("tenant_id", "envelope_id", "signer_id", "created_at" DESC);
--> statement-breakpoint
CREATE INDEX "signer_auth_tenant_active_idx" ON "signer_authentications" USING btree ("tenant_id", "signer_id", "expires_at") WHERE consumed_at IS NULL;
--> statement-breakpoint
REVOKE ALL ON TABLE "signer_authentications" FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "signer_authentications" TO stacksign_app;
--> statement-breakpoint
ALTER TABLE "signer_authentications" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "signer_authentications" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS signer_authentications_isolation_policy ON "signer_authentications";
--> statement-breakpoint
CREATE POLICY signer_authentications_isolation_policy ON "signer_authentications"
  FOR ALL
  TO PUBLIC
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
