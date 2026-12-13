CREATE TABLE "signature_fields" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "envelope_id" uuid NOT NULL,
  "document_id" uuid NOT NULL,
  "signer_id" uuid NOT NULL,
  "field_type" text DEFAULT 'signature' NOT NULL,
  "page_number" integer NOT NULL,
  "position_x" double precision NOT NULL,
  "position_y" double precision NOT NULL,
  "width" double precision NOT NULL,
  "height" double precision NOT NULL,
  "required" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "signature_fields"
  ADD CONSTRAINT "signature_fields_tenant_id_tenants_id_fk"
  FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "signature_fields"
  ADD CONSTRAINT "signature_fields_tenant_envelope_doc_fk"
  FOREIGN KEY ("tenant_id", "envelope_id", "document_id")
  REFERENCES "public"."documents"("tenant_id", "envelope_id", "id") ON DELETE restrict ON UPDATE restrict;
--> statement-breakpoint
ALTER TABLE "signature_fields"
  ADD CONSTRAINT "signature_fields_tenant_envelope_signer_fk"
  FOREIGN KEY ("tenant_id", "envelope_id", "signer_id")
  REFERENCES "public"."signers"("tenant_id", "envelope_id", "id") ON DELETE restrict ON UPDATE restrict;
--> statement-breakpoint
ALTER TABLE "signature_fields"
  ADD CONSTRAINT "signature_fields_field_type_check"
  CHECK (field_type IN ('signature', 'initials', 'date', 'text'));
--> statement-breakpoint
ALTER TABLE "signature_fields"
  ADD CONSTRAINT "signature_fields_page_number_check"
  CHECK (page_number >= 1);
--> statement-breakpoint
ALTER TABLE "signature_fields"
  ADD CONSTRAINT "signature_fields_geometry_check"
  CHECK (
    position_x <> 'NaN'::double precision
    AND position_y <> 'NaN'::double precision
    AND width <> 'NaN'::double precision
    AND height <> 'NaN'::double precision
    AND position_x >= 0 AND position_x <= 1
    AND position_y >= 0 AND position_y <= 1
    AND width > 0 AND height > 0
    AND position_x + width <= 1
    AND position_y + height <= 1
  );
--> statement-breakpoint
CREATE INDEX "signature_fields_tenant_envelope_doc_page_idx" ON "signature_fields" USING btree ("tenant_id", "envelope_id", "document_id", "page_number");
--> statement-breakpoint
CREATE INDEX "signature_fields_tenant_envelope_signer_idx" ON "signature_fields" USING btree ("tenant_id", "envelope_id", "signer_id");
--> statement-breakpoint
REVOKE ALL ON TABLE "signature_fields" FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "signature_fields" TO stacksign_app;
--> statement-breakpoint
ALTER TABLE "signature_fields" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "signature_fields" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS signature_fields_isolation_policy ON "signature_fields";
--> statement-breakpoint
CREATE POLICY signature_fields_isolation_policy ON "signature_fields"
  FOR ALL
  TO PUBLIC
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
