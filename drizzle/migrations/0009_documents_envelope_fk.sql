-- Pré-check defensivo: impede criar FK se houver documents.envelope_id órfão
DO $$
DECLARE
  v_orphans bigint;
BEGIN
  SELECT count(*) INTO v_orphans
  FROM public.documents d
  LEFT JOIN public.envelopes e
    ON e.tenant_id = d.tenant_id AND e.id = d.envelope_id
  WHERE d.envelope_id IS NOT NULL
    AND e.id IS NULL;

  IF v_orphans > 0 THEN
    RAISE EXCEPTION 'Cannot add documents_tenant_envelope_fk: found % document(s) with orphan envelope_id', v_orphans;
  END IF;
END
$$;
--> statement-breakpoint
ALTER TABLE "documents"
  ADD CONSTRAINT "documents_tenant_id_id_unique" UNIQUE ("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "documents"
  ADD CONSTRAINT "documents_tenant_envelope_id_unique" UNIQUE ("tenant_id", "envelope_id", "id");
--> statement-breakpoint
ALTER TABLE "documents"
  ADD CONSTRAINT "documents_tenant_envelope_fk"
  FOREIGN KEY ("tenant_id", "envelope_id")
  REFERENCES "public"."envelopes"("tenant_id", "id")
  MATCH SIMPLE ON DELETE restrict ON UPDATE restrict;
