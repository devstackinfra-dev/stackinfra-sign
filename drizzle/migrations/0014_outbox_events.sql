DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stacksign_outbox_owner') THEN
    CREATE ROLE stacksign_outbox_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stacksign_outbox_runner') THEN
    CREATE ROLE stacksign_outbox_runner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM PUBLIC, stacksign_app, stacksign_auth_lookup, stacksign_outbox_owner, stacksign_outbox_runner;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO stacksign_outbox_owner, stacksign_outbox_runner;
--> statement-breakpoint
CREATE TABLE "outbox_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "aggregate_type" text NOT NULL,
  "aggregate_id" uuid NOT NULL,
  "event_type" text NOT NULL,
  "payload_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "max_attempts" integer DEFAULT 5 NOT NULL,
  "retry_count" integer DEFAULT 0 NOT NULL,
  "total_attempts" integer DEFAULT 0 NOT NULL,
  "available_at" timestamp with time zone DEFAULT now() NOT NULL,
  "lease_expires_at" timestamp with time zone,
  "locked_by" text,
  "claim_token" uuid,
  "processed_at" timestamp with time zone,
  "last_error_code" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "outbox_events_tenant_id_id_unique" UNIQUE ("tenant_id", "id")
);
--> statement-breakpoint
CREATE TABLE "outbox_delivery_secrets" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "outbox_event_id" uuid NOT NULL,
  "delivery_idempotency_key" text NOT NULL,
  "delivery_status" text DEFAULT 'pending' NOT NULL,
  "key_version" integer DEFAULT 1 NOT NULL,
  "ciphertext" text,
  "iv" text,
  "auth_tag" text,
  "expires_at" timestamp with time zone NOT NULL,
  "consumed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "outbox_delivery_secrets_tenant_idempotency_unique" UNIQUE ("tenant_id", "delivery_idempotency_key"),
  CONSTRAINT "outbox_delivery_secrets_tenant_event_unique" UNIQUE ("tenant_id", "outbox_event_id")
);
--> statement-breakpoint
ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_tenant_id_tenants_id_fk"
  FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "outbox_delivery_secrets"
  ADD CONSTRAINT "outbox_delivery_secrets_tenant_id_tenants_id_fk"
  FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "outbox_delivery_secrets"
  ADD CONSTRAINT "outbox_delivery_secrets_tenant_event_fk"
  FOREIGN KEY ("tenant_id", "outbox_event_id")
  REFERENCES "public"."outbox_events"("tenant_id", "id") ON DELETE cascade ON UPDATE restrict;
--> statement-breakpoint
ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_aggregate_type_check"
  CHECK (aggregate_type IN ('envelope', 'signer', 'document', 'user', 'webhook'));
--> statement-breakpoint
ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_status_check"
  CHECK (status IN ('pending', 'processing', 'processed', 'failed'));
--> statement-breakpoint
ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_attempts_bounds_check"
  CHECK (attempts >= 0 AND max_attempts >= 1 AND max_attempts <= 20 AND attempts <= max_attempts);
--> statement-breakpoint
ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_retry_counters_check"
  CHECK (retry_count >= 0 AND retry_count <= 20 AND total_attempts >= attempts);
--> statement-breakpoint
ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_pending_not_exhausted_check"
  CHECK (status <> 'pending' OR attempts < max_attempts);
--> statement-breakpoint
ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_processing_lease_check"
  CHECK (status <> 'processing' OR (claim_token IS NOT NULL AND lease_expires_at IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_processed_at_check"
  CHECK (status <> 'processed' OR processed_at IS NOT NULL);
--> statement-breakpoint
ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_payload_size_check"
  CHECK (octet_length(payload_json::text) <= 65536);
--> statement-breakpoint
ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_error_code_len_check"
  CHECK (last_error_code IS NULL OR length(last_error_code) <= 128);
--> statement-breakpoint
ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_locked_by_len_check"
  CHECK (locked_by IS NULL OR length(locked_by) <= 128);
--> statement-breakpoint
ALTER TABLE "outbox_delivery_secrets"
  ADD CONSTRAINT "outbox_delivery_secrets_status_check"
  CHECK (delivery_status IN ('pending', 'sending', 'sent', 'failed'));
--> statement-breakpoint
ALTER TABLE "outbox_delivery_secrets"
  ADD CONSTRAINT "outbox_delivery_secrets_key_version_check"
  CHECK (key_version >= 1);
--> statement-breakpoint
ALTER TABLE "outbox_delivery_secrets"
  ADD CONSTRAINT "outbox_delivery_secrets_zeroized_check"
  CHECK (
    (delivery_status IN ('pending', 'sending') AND ciphertext IS NOT NULL AND iv IS NOT NULL AND auth_tag IS NOT NULL)
    OR
    (delivery_status IN ('sent', 'failed') AND ciphertext IS NULL AND iv IS NULL AND auth_tag IS NULL)
  );
--> statement-breakpoint
ALTER TABLE "outbox_delivery_secrets"
  ADD CONSTRAINT "outbox_delivery_secrets_sizes_check"
  CHECK (
    (ciphertext IS NULL OR length(ciphertext) <= 8192)
    AND (iv IS NULL OR length(iv) <= 64)
    AND (auth_tag IS NULL OR length(auth_tag) <= 64)
  );
--> statement-breakpoint
CREATE INDEX "outbox_events_pending_available_idx"
  ON "outbox_events" USING btree ("available_at", "id")
  WHERE status = 'pending';
--> statement-breakpoint
CREATE INDEX "outbox_events_processing_lease_idx"
  ON "outbox_events" USING btree ("lease_expires_at", "id")
  WHERE status = 'processing';
--> statement-breakpoint
CREATE INDEX "outbox_events_tenant_status_created_idx"
  ON "outbox_events" USING btree ("tenant_id", "status", "created_at" DESC);
--> statement-breakpoint
CREATE INDEX "outbox_delivery_secrets_expires_active_idx"
  ON "outbox_delivery_secrets" USING btree ("expires_at")
  WHERE delivery_status IN ('pending', 'sending');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.prevent_premature_delivery_secret_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.delivery_status IN ('pending', 'sending')
     OR OLD.ciphertext IS NOT NULL
     OR OLD.iv IS NOT NULL
     OR OLD.auth_tag IS NOT NULL
     OR OLD.created_at > now() - interval '30 days' THEN
    RAISE EXCEPTION 'cannot delete active, non-zeroized, or <30d outbox_delivery_secrets tombstone';
  END IF;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS outbox_delivery_secrets_protect_delete ON "outbox_delivery_secrets";
--> statement-breakpoint
CREATE TRIGGER outbox_delivery_secrets_protect_delete
  BEFORE DELETE ON "outbox_delivery_secrets"
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_premature_delivery_secret_delete();
--> statement-breakpoint
REVOKE ALL ON TABLE "outbox_events", "outbox_delivery_secrets" FROM PUBLIC, stacksign_app, stacksign_auth_lookup, stacksign_outbox_owner, stacksign_outbox_runner;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "outbox_events" TO stacksign_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "outbox_delivery_secrets" TO stacksign_app;
--> statement-breakpoint
GRANT SELECT, UPDATE, DELETE ON TABLE "outbox_events" TO stacksign_outbox_owner;
--> statement-breakpoint
ALTER TABLE "outbox_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "outbox_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS outbox_events_tenant_isolation_policy ON "outbox_events";
--> statement-breakpoint
CREATE POLICY outbox_events_tenant_isolation_policy ON "outbox_events"
  FOR ALL
  TO stacksign_app
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS outbox_events_worker_claim_select_policy ON "outbox_events";
--> statement-breakpoint
CREATE POLICY outbox_events_worker_claim_select_policy ON "outbox_events"
  FOR SELECT
  TO stacksign_outbox_owner
  USING (
    current_setting('app.outbox_worker_op', true) = 'claim'
    AND status IN ('pending', 'processing', 'failed')
  );
--> statement-breakpoint
DROP POLICY IF EXISTS outbox_events_worker_claim_update_policy ON "outbox_events";
--> statement-breakpoint
CREATE POLICY outbox_events_worker_claim_update_policy ON "outbox_events"
  FOR UPDATE
  TO stacksign_outbox_owner
  USING (
    current_setting('app.outbox_worker_op', true) = 'claim'
    AND (
      (status = 'pending' AND available_at <= now() AND attempts < max_attempts)
      OR (status = 'processing' AND lease_expires_at < now())
    )
  )
  WITH CHECK (
    current_setting('app.outbox_worker_op', true) = 'claim'
    AND status IN ('processing', 'failed')
  );
--> statement-breakpoint
DROP POLICY IF EXISTS outbox_events_worker_purge_select_policy ON "outbox_events";
--> statement-breakpoint
CREATE POLICY outbox_events_worker_purge_select_policy ON "outbox_events"
  FOR SELECT
  TO stacksign_outbox_owner
  USING (
    current_setting('app.outbox_worker_op', true) = 'purge'
    AND status = 'processed'
    AND processed_at IS NOT NULL
    AND processed_at < now() - interval '30 days'
  );
--> statement-breakpoint
DROP POLICY IF EXISTS outbox_events_worker_purge_delete_policy ON "outbox_events";
--> statement-breakpoint
CREATE POLICY outbox_events_worker_purge_delete_policy ON "outbox_events"
  FOR DELETE
  TO stacksign_outbox_owner
  USING (
    current_setting('app.outbox_worker_op', true) = 'purge'
    AND status = 'processed'
    AND processed_at IS NOT NULL
    AND processed_at < now() - interval '30 days'
  );
--> statement-breakpoint
ALTER TABLE "outbox_delivery_secrets" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "outbox_delivery_secrets" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS outbox_delivery_secrets_isolation_policy ON "outbox_delivery_secrets";
--> statement-breakpoint
CREATE POLICY outbox_delivery_secrets_isolation_policy ON "outbox_delivery_secrets"
  FOR ALL
  TO stacksign_app
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.outbox_claim_batch(
  p_limit integer DEFAULT 20,
  p_locked_by text DEFAULT 'stacksign-web',
  p_lease_seconds integer DEFAULT 120
)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  aggregate_type text,
  aggregate_id uuid,
  event_type text,
  payload_json jsonb,
  attempts integer,
  max_attempts integer,
  claim_token uuid,
  lease_expires_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 50);
  v_lease integer := LEAST(GREATEST(COALESCE(p_lease_seconds, 120), 30), 600);
  v_locked_by text := left(COALESCE(NULLIF(trim(p_locked_by), ''), 'stacksign-web'), 128);
BEGIN
  PERFORM set_config('app.outbox_worker_op', 'claim', true);

  WITH exhausted AS (
    SELECT oe.id
    FROM public.outbox_events oe
    WHERE oe.status = 'processing'
      AND oe.lease_expires_at < now()
      AND oe.attempts >= oe.max_attempts
    ORDER BY oe.lease_expires_at ASC, oe.id ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.outbox_events oe
  SET status = 'failed',
      last_error_code = 'MAX_ATTEMPTS_EXCEEDED',
      claim_token = NULL,
      lease_expires_at = NULL,
      locked_by = NULL
  FROM exhausted
  WHERE oe.id = exhausted.id;

  RETURN QUERY
  WITH eligible AS (
    SELECT oe.id, oe.status AS prev_status
    FROM public.outbox_events oe
    WHERE (
        (oe.status = 'pending' AND oe.available_at <= now() AND oe.attempts < oe.max_attempts)
        OR (oe.status = 'processing' AND oe.lease_expires_at < now() AND oe.attempts < oe.max_attempts)
      )
    ORDER BY oe.available_at ASC, oe.id ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.outbox_events oe
  SET status = 'processing',
      attempts = oe.attempts + 1,
      total_attempts = oe.total_attempts + 1,
      claim_token = gen_random_uuid(),
      lease_expires_at = now() + make_interval(secs => v_lease),
      locked_by = v_locked_by,
      last_error_code = CASE
        WHEN eligible.prev_status = 'processing' THEN 'LEASE_EXPIRED'
        ELSE oe.last_error_code
      END
  FROM eligible
  WHERE oe.id = eligible.id
  RETURNING oe.id, oe.tenant_id, oe.aggregate_type, oe.aggregate_id,
            oe.event_type, oe.payload_json, oe.attempts, oe.max_attempts,
            oe.claim_token, oe.lease_expires_at;

  PERFORM set_config('app.outbox_worker_op', '', true);
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('app.outbox_worker_op', '', true);
    RAISE;
END;
$$;
--> statement-breakpoint
ALTER FUNCTION public.outbox_claim_batch(integer, text, integer) OWNER TO stacksign_outbox_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.outbox_claim_batch(integer, text, integer) FROM PUBLIC, stacksign_app, stacksign_auth_lookup;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.outbox_claim_batch(integer, text, integer) TO stacksign_outbox_runner;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.outbox_purge_processed(
  p_retention_days integer DEFAULT 30,
  p_batch_limit integer DEFAULT 500
)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_days integer := GREATEST(COALESCE(p_retention_days, 30), 30);
  v_limit integer := LEAST(GREATEST(COALESCE(p_batch_limit, 500), 1), 1000);
  v_deleted integer := 0;
BEGIN
  PERFORM set_config('app.outbox_worker_op', 'purge', true);

  DELETE FROM public.outbox_events oe
  WHERE oe.id IN (
    SELECT sub.id
    FROM public.outbox_events sub
    WHERE sub.status = 'processed'
      AND sub.processed_at IS NOT NULL
      AND sub.processed_at < now() - make_interval(days => v_days)
    ORDER BY sub.processed_at ASC, sub.id ASC
    LIMIT v_limit
  );

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  PERFORM set_config('app.outbox_worker_op', '', true);
  RETURN v_deleted;
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('app.outbox_worker_op', '', true);
    RAISE;
END;
$$;
--> statement-breakpoint
ALTER FUNCTION public.outbox_purge_processed(integer, integer) OWNER TO stacksign_outbox_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.outbox_purge_processed(integer, integer) FROM PUBLIC, stacksign_app, stacksign_auth_lookup;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.outbox_purge_processed(integer, integer) TO stacksign_outbox_runner;
