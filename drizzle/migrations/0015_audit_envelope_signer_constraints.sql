-- Pré-check defensivo em audit_events antes de adicionar constraints compostas
DO $$
DECLARE
  v_invalid_signer bigint;
  v_orphan_env bigint;
  v_orphan_signer bigint;
BEGIN
  SELECT count(*) INTO v_invalid_signer
  FROM public.audit_events
  WHERE signer_id IS NOT NULL AND envelope_id IS NULL;

  IF v_invalid_signer > 0 THEN
    RAISE EXCEPTION 'Cannot harden audit_events: found % row(s) with signer_id and NULL envelope_id', v_invalid_signer;
  END IF;

  SELECT count(*) INTO v_orphan_env
  FROM public.audit_events ae
  LEFT JOIN public.envelopes e ON e.tenant_id = ae.tenant_id AND e.id = ae.envelope_id
  WHERE ae.envelope_id IS NOT NULL AND e.id IS NULL;

  IF v_orphan_env > 0 THEN
    RAISE EXCEPTION 'Cannot harden audit_events: found % row(s) with orphan envelope_id', v_orphan_env;
  END IF;

  SELECT count(*) INTO v_orphan_signer
  FROM public.audit_events ae
  LEFT JOIN public.signers s ON s.tenant_id = ae.tenant_id AND s.envelope_id = ae.envelope_id AND s.id = ae.signer_id
  WHERE ae.signer_id IS NOT NULL AND s.id IS NULL;

  IF v_orphan_signer > 0 THEN
    RAISE EXCEPTION 'Cannot harden audit_events: found % row(s) with orphan signer_id', v_orphan_signer;
  END IF;
END
$$;
--> statement-breakpoint
ALTER TABLE "audit_events"
  ADD CONSTRAINT "audit_events_signer_requires_envelope_check"
  CHECK (signer_id IS NULL OR envelope_id IS NOT NULL);
--> statement-breakpoint
ALTER TABLE "audit_events"
  ADD CONSTRAINT "audit_events_tenant_envelope_fk"
  FOREIGN KEY ("tenant_id", "envelope_id")
  REFERENCES "public"."envelopes"("tenant_id", "id")
  MATCH SIMPLE ON DELETE restrict ON UPDATE restrict;
--> statement-breakpoint
ALTER TABLE "audit_events"
  ADD CONSTRAINT "audit_events_tenant_envelope_signer_fk"
  FOREIGN KEY ("tenant_id", "envelope_id", "signer_id")
  REFERENCES "public"."signers"("tenant_id", "envelope_id", "id")
  MATCH SIMPLE ON DELETE restrict ON UPDATE restrict;
--> statement-breakpoint
CREATE INDEX "audit_events_tenant_envelope_signer_idx"
  ON "audit_events" USING btree ("tenant_id", "envelope_id", "signer_id", "occurred_at")
  WHERE signer_id IS NOT NULL;
