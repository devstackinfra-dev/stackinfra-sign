CREATE TABLE "envelope_artifacts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "envelope_id" uuid NOT NULL,
  "document_id" uuid,
  "artifact_type" text NOT NULL,
  "object_key" text NOT NULL,
  "sha256_hash" text NOT NULL,
  "size_bytes" bigint NOT NULL,
  "content_type" text DEFAULT 'application/pdf' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "envelope_artifacts_object_key_unique" UNIQUE ("object_key")
);
--> statement-breakpoint
ALTER TABLE "envelope_artifacts"
  ADD CONSTRAINT "envelope_artifacts_tenant_id_tenants_id_fk"
  FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "envelope_artifacts"
  ADD CONSTRAINT "envelope_artifacts_tenant_envelope_fk"
  FOREIGN KEY ("tenant_id", "envelope_id")
  REFERENCES "public"."envelopes"("tenant_id", "id") ON DELETE restrict ON UPDATE restrict;
--> statement-breakpoint
ALTER TABLE "envelope_artifacts"
  ADD CONSTRAINT "envelope_artifacts_tenant_envelope_doc_fk"
  FOREIGN KEY ("tenant_id", "envelope_id", "document_id")
  REFERENCES "public"."documents"("tenant_id", "envelope_id", "id") MATCH SIMPLE ON DELETE restrict ON UPDATE restrict;
--> statement-breakpoint
ALTER TABLE "envelope_artifacts"
  ADD CONSTRAINT "envelope_artifacts_type_check"
  CHECK (artifact_type IN ('original_reference', 'final_pdf'));
--> statement-breakpoint
ALTER TABLE "envelope_artifacts"
  ADD CONSTRAINT "envelope_artifacts_document_scope_check"
  CHECK (
    (artifact_type = 'original_reference' AND document_id IS NOT NULL)
    OR
    (artifact_type = 'final_pdf' AND document_id IS NULL)
  );
--> statement-breakpoint
ALTER TABLE "envelope_artifacts"
  ADD CONSTRAINT "envelope_artifacts_sha256_check"
  CHECK (sha256_hash ~ '^[a-f0-9]{64}$');
--> statement-breakpoint
ALTER TABLE "envelope_artifacts"
  ADD CONSTRAINT "envelope_artifacts_size_check"
  CHECK (size_bytes > 0);
--> statement-breakpoint
ALTER TABLE "envelope_artifacts"
  ADD CONSTRAINT "envelope_artifacts_content_type_check"
  CHECK (content_type = 'application/pdf');
--> statement-breakpoint
CREATE UNIQUE INDEX "envelope_artifacts_final_pdf_uidx"
  ON "envelope_artifacts" USING btree ("tenant_id", "envelope_id")
  WHERE artifact_type = 'final_pdf';
--> statement-breakpoint
CREATE UNIQUE INDEX "envelope_artifacts_original_ref_uidx"
  ON "envelope_artifacts" USING btree ("tenant_id", "envelope_id", "document_id")
  WHERE artifact_type = 'original_reference';
--> statement-breakpoint
CREATE INDEX "envelope_artifacts_tenant_envelope_idx"
  ON "envelope_artifacts" USING btree ("tenant_id", "envelope_id", "created_at");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.prevent_envelope_artifacts_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'envelope_artifacts is immutable: % is not allowed', TG_OP;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS envelope_artifacts_no_update_delete ON "envelope_artifacts";
--> statement-breakpoint
CREATE TRIGGER envelope_artifacts_no_update_delete
  BEFORE UPDATE OR DELETE ON "envelope_artifacts"
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_envelope_artifacts_mutation();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.enforce_envelope_completed_has_final_artifact()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.status = 'completed' THEN
    IF NEW.status <> 'completed' AND NEW.status <> 'voided' THEN
      RAISE EXCEPTION 'completed envelope cannot revert to status %', NEW.status;
    END IF;
    IF NEW.completed_at IS DISTINCT FROM OLD.completed_at THEN
      RAISE EXCEPTION 'completed_at cannot be modified after envelope completion';
    END IF;
  END IF;

  IF NEW.status = 'completed' AND (OLD.status IS DISTINCT FROM 'completed') THEN
    IF NEW.completed_at IS NULL THEN
      RAISE EXCEPTION 'envelope completed requires completed_at';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM public.envelope_artifacts ea
      WHERE ea.tenant_id = NEW.tenant_id
        AND ea.envelope_id = NEW.id
        AND ea.artifact_type = 'final_pdf'
    ) THEN
      RAISE EXCEPTION 'envelope cannot transition to completed without persisted final_pdf artifact';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS envelopes_require_final_artifact_on_completed ON "envelopes";
--> statement-breakpoint
CREATE TRIGGER envelopes_require_final_artifact_on_completed
  BEFORE UPDATE ON "envelopes"
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_envelope_completed_has_final_artifact();
--> statement-breakpoint
REVOKE ALL ON TABLE "envelope_artifacts" FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "envelope_artifacts" TO stacksign_app;
--> statement-breakpoint
ALTER TABLE "envelope_artifacts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "envelope_artifacts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS envelope_artifacts_isolation_policy ON "envelope_artifacts";
--> statement-breakpoint
CREATE POLICY envelope_artifacts_isolation_policy ON "envelope_artifacts"
  FOR ALL
  TO PUBLIC
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
