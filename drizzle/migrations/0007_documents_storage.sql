CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"envelope_id" uuid,
	"original_filename" text NOT NULL,
	"object_key" text NOT NULL,
	"storage_provider" text DEFAULT 'cloudflare_r2' NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" bigint DEFAULT 0 NOT NULL,
	"sha256_hash" text,
	"status" text DEFAULT 'upload_pending' NOT NULL,
	"uploaded_by_user_id" uuid,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"validated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "documents_object_key_unique" UNIQUE("object_key")
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"route" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"response_status" integer NOT NULL,
	"response_body_json" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_uploaded_by_user_id_users_id_fk" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documents_tenant_envelope_idx" ON "documents" USING btree ("tenant_id","envelope_id");--> statement-breakpoint
CREATE INDEX "documents_tenant_status_created_idx" ON "documents" USING btree ("tenant_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idempotency_keys_tenant_route_key_uidx" ON "idempotency_keys" USING btree ("tenant_id","route","idempotency_key");--> statement-breakpoint

-- Constraints de integridade e estados em documents
ALTER TABLE "documents"
  ADD CONSTRAINT "documents_status_check"
  CHECK (status IN ('upload_pending', 'uploading', 'validating', 'available', 'failed', 'rejected', 'deleted'));--> statement-breakpoint

ALTER TABLE "documents"
  ADD CONSTRAINT "documents_sha256_format_check"
  CHECK (sha256_hash IS NULL OR sha256_hash ~ '^[a-f0-9]{64}$');--> statement-breakpoint

ALTER TABLE "documents"
  ADD CONSTRAINT "documents_size_nonnegative_check"
  CHECK (size_bytes >= 0);--> statement-breakpoint

-- Permissões mínimas para a role da aplicação (sem DELETE físico em documents)
REVOKE ALL ON TABLE "documents", "idempotency_keys" FROM PUBLIC;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "documents" TO stacksign_app;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "idempotency_keys" TO stacksign_app;--> statement-breakpoint

-- Row Level Security (ENABLE + FORCE)
ALTER TABLE "documents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS documents_isolation_policy ON "documents";--> statement-breakpoint
CREATE POLICY documents_isolation_policy ON "documents"
  FOR ALL
  TO PUBLIC
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

ALTER TABLE "idempotency_keys" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "idempotency_keys" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS idempotency_keys_isolation_policy ON "idempotency_keys";--> statement-breakpoint
CREATE POLICY idempotency_keys_isolation_policy ON "idempotency_keys"
  FOR ALL
  TO PUBLIC
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);