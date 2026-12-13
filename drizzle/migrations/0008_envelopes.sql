CREATE TABLE "envelopes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "title" text NOT NULL,
  "external_reference" text,
  "status" text DEFAULT 'draft' NOT NULL,
  "signing_order" text DEFAULT 'sequential' NOT NULL,
  "created_by_user_id" uuid,
  "expires_at" timestamp with time zone,
  "sent_at" timestamp with time zone,
  "completed_at" timestamp with time zone,
  "cancelled_at" timestamp with time zone,
  "rejected_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "envelopes_tenant_id_id_unique" UNIQUE ("tenant_id", "id")
);
--> statement-breakpoint
ALTER TABLE "envelopes"
  ADD CONSTRAINT "envelopes_tenant_id_tenants_id_fk"
  FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "envelopes"
  ADD CONSTRAINT "envelopes_created_by_user_id_users_id_fk"
  FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "envelopes"
  ADD CONSTRAINT "envelopes_title_check"
  CHECK (length(trim(title)) > 0 AND length(title) <= 255);
--> statement-breakpoint
ALTER TABLE "envelopes"
  ADD CONSTRAINT "envelopes_external_reference_check"
  CHECK (external_reference IS NULL OR length(external_reference) <= 128);
--> statement-breakpoint
ALTER TABLE "envelopes"
  ADD CONSTRAINT "envelopes_status_check"
  CHECK (status IN ('draft', 'pending', 'partially_signed', 'finalizing', 'completed', 'cancelled', 'expired', 'rejected', 'voided'));
--> statement-breakpoint
ALTER TABLE "envelopes"
  ADD CONSTRAINT "envelopes_signing_order_check"
  CHECK (signing_order IN ('sequential', 'parallel'));
--> statement-breakpoint
CREATE INDEX "envelopes_tenant_status_created_idx" ON "envelopes" USING btree ("tenant_id", "status", "created_at" DESC, "id" DESC);
--> statement-breakpoint
CREATE INDEX "envelopes_tenant_creator_created_idx" ON "envelopes" USING btree ("tenant_id", "created_by_user_id", "created_at" DESC, "id" DESC);
--> statement-breakpoint
CREATE INDEX "envelopes_tenant_external_ref_idx" ON "envelopes" USING btree ("tenant_id", "external_reference") WHERE external_reference IS NOT NULL;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.enforce_envelope_initial_draft_on_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.status <> 'draft' THEN
    RAISE EXCEPTION 'new envelopes must be created in draft status (received: %)', NEW.status;
  END IF;
  IF NEW.sent_at IS NOT NULL
     OR NEW.completed_at IS NOT NULL
     OR NEW.cancelled_at IS NOT NULL
     OR NEW.rejected_at IS NOT NULL THEN
    RAISE EXCEPTION 'new draft envelopes cannot have lifecycle timestamps pre-populated';
  END IF;
  IF NEW.expires_at IS NOT NULL AND NEW.expires_at <= NEW.created_at THEN
    RAISE EXCEPTION 'envelope expires_at must be greater than created_at';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS envelopes_enforce_initial_draft_insert ON "envelopes";
--> statement-breakpoint
CREATE TRIGGER envelopes_enforce_initial_draft_insert
  BEFORE INSERT ON "envelopes"
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_envelope_initial_draft_on_insert();
--> statement-breakpoint
REVOKE ALL ON TABLE "envelopes" FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "envelopes" TO stacksign_app;
--> statement-breakpoint
ALTER TABLE "envelopes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "envelopes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS envelopes_isolation_policy ON "envelopes";
--> statement-breakpoint
CREATE POLICY envelopes_isolation_policy ON "envelopes"
  FOR ALL
  TO PUBLIC
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
