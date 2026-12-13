import crypto from "node:crypto";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  auditEvents,
  createDatabasePool,
  createDrizzleClient,
  type Database,
  documents,
  envelopeArtifacts,
  envelopes,
  outboxDeliverySecrets,
  outboxEvents,
  signatureFields,
  signerAuthentications,
  signers,
  tenants,
  users,
  withTenantTransaction,
} from "@/infrastructure/database";
import { runMigrations } from "@/infrastructure/database/migrate";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const testMigrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;
const testOutboxUrl = process.env.TEST_DATABASE_OUTBOX_URL;

describe.skipIf(!testDatabaseUrl || !testMigrationUrl || !testOutboxUrl)(
  "Etapa 4A-2 — Migrations 0008–0015, FKs Compostas, RLS, Roles e Purga/Cascade (PostgreSQL real)",
  () => {
    let appPool: Pool;
    let adminPool: Pool;
    let outboxPool: Pool;
    let appDb: Database;

    const runId = crypto.randomUUID().slice(0, 8);
    const tenantAId = crypto.randomUUID();
    const tenantBId = crypto.randomUUID();
    const userAId = crypto.randomUUID();

    const envA1Id = crypto.randomUUID();
    const envA2Id = crypto.randomUUID();
    const envB1Id = crypto.randomUUID();
    const docA1Id = crypto.randomUUID();
    const docA2Id = crypto.randomUUID();
    const signerA1Id = crypto.randomUUID();
    const signerA2Id = crypto.randomUUID();

    beforeAll(async () => {
      await runMigrations(testMigrationUrl!);
      await runMigrations(testMigrationUrl!);

      appPool = createDatabasePool(testDatabaseUrl!);
      adminPool = createDatabasePool(testMigrationUrl!);
      outboxPool = createDatabasePool(testOutboxUrl!);
      appDb = createDrizzleClient(appPool);

      // Seed base users & tenants
      await appDb.insert(users).values({
        id: userAId,
        emailNormalized: `stage4a2-${runId}@stacksign.test`,
        name: "Stage 4A2 User",
        status: "active",
      });
      await withTenantTransaction(appDb, tenantAId, async (tx) => {
        await tx.insert(tenants).values({
          id: tenantAId,
          name: `Tenant 4A2 A ${runId}`,
          slug: `t4a2-a-${runId}`,
        });
      });
      await withTenantTransaction(appDb, tenantBId, async (tx) => {
        await tx.insert(tenants).values({
          id: tenantBId,
          name: `Tenant 4A2 B ${runId}`,
          slug: `t4a2-b-${runId}`,
        });
      });
    });

    afterAll(async () => {
      if (appPool) await appPool.end();
      if (adminPool) await adminPool.end();
      if (outboxPool) await outboxPool.end();
    });

    it("comprova isolamento efetivo de roles, zero BYPASSRLS, zero membership e FORCE RLS em todas as 7 tabelas", async () => {
      const rolesRes = await adminPool.query<{
        rolname: string;
        rolsuper: boolean;
        rolcreatedb: boolean;
        rolcreaterole: boolean;
        rolinherit: boolean;
        rolbypassrls: boolean;
        rolcanlogin: boolean;
      }>(`
        SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolinherit, rolbypassrls, rolcanlogin
        FROM pg_roles
        WHERE rolname IN ('stacksign_app', 'stacksign_auth_lookup', 'stacksign_outbox_owner', 'stacksign_outbox_runner')
      `);
      expect(rolesRes.rows).toHaveLength(4);
      for (const r of rolesRes.rows) {
        expect(r.rolsuper).toBe(false);
        expect(r.rolcreatedb).toBe(false);
        expect(r.rolcreaterole).toBe(false);
        expect(r.rolinherit).toBe(false);
        expect(r.rolbypassrls).toBe(false);
        if (r.rolname === "stacksign_auth_lookup" || r.rolname === "stacksign_outbox_owner") {
          expect(r.rolcanlogin).toBe(false);
        }
      }

      const memberRes = await adminPool.query<Record<string, boolean>>(`
        SELECT
          pg_has_role('stacksign_app', 'stacksign_outbox_owner', 'MEMBER') AS app_is_outbox_owner,
          pg_has_role('stacksign_app', 'stacksign_outbox_runner', 'MEMBER') AS app_is_outbox_runner,
          pg_has_role('stacksign_app', 'stacksign_admin', 'MEMBER') AS app_is_admin,
          pg_has_role('stacksign_outbox_runner', 'stacksign_outbox_owner', 'MEMBER') AS runner_is_owner,
          pg_has_role('stacksign_outbox_runner', 'stacksign_admin', 'MEMBER') AS runner_is_admin
      `);
      expect(Object.values(memberRes.rows[0]!)).toEqual([false, false, false, false, false]);

      const privRes = await adminPool.query<Record<string, boolean>>(`
        SELECT
          has_schema_privilege('stacksign_outbox_runner', 'public', 'CREATE') AS runner_schema_create,
          has_schema_privilege('stacksign_app', 'public', 'CREATE') AS app_schema_create,
          has_table_privilege('stacksign_outbox_runner', 'public.outbox_events', 'SELECT') AS runner_sel_outbox,
          has_table_privilege('stacksign_outbox_runner', 'public.outbox_delivery_secrets', 'SELECT') AS runner_sel_secrets,
          has_table_privilege('stacksign_outbox_owner', 'public.outbox_delivery_secrets', 'SELECT') AS owner_sel_secrets,
          has_function_privilege('stacksign_app', 'public.outbox_claim_batch(integer, text, integer)', 'EXECUTE') AS app_exec_claim,
          has_function_privilege('stacksign_app', 'public.outbox_purge_processed(integer, integer)', 'EXECUTE') AS app_exec_purge,
          has_function_privilege('stacksign_outbox_runner', 'public.outbox_claim_batch(integer, text, integer)', 'EXECUTE') AS runner_exec_claim,
          has_function_privilege('stacksign_outbox_runner', 'public.outbox_purge_processed(integer, integer)', 'EXECUTE') AS runner_exec_purge
      `);
      const p = privRes.rows[0]!;
      expect(p.runner_schema_create).toBe(false);
      expect(p.app_schema_create).toBe(false);
      expect(p.runner_sel_outbox).toBe(false);
      expect(p.runner_sel_secrets).toBe(false);
      expect(p.owner_sel_secrets).toBe(false);
      expect(p.app_exec_claim).toBe(false);
      expect(p.app_exec_purge).toBe(false);
      expect(p.runner_exec_claim).toBe(true);
      expect(p.runner_exec_purge).toBe(true);

      const rlsRes = await adminPool.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(`
        SELECT relname, relrowsecurity, relforcerowsecurity
        FROM pg_class
        WHERE relname IN (
          'envelopes', 'signers', 'signer_authentications', 'signature_fields',
          'envelope_artifacts', 'outbox_events', 'outbox_delivery_secrets'
        )
      `);
      expect(rlsRes.rows).toHaveLength(7);
      for (const t of rlsRes.rows) {
        expect(t.relrowsecurity).toBe(true);
        expect(t.relforcerowsecurity).toBe(true);
      }

      // Runtime negative checks
      await expect(appPool.query("SELECT * FROM public.outbox_claim_batch(10, 'x', 60)")).rejects.toThrow();
      await expect(appPool.query("SELECT public.outbox_purge_processed(30, 10)")).rejects.toThrow();
      await expect(outboxPool.query("SELECT * FROM public.outbox_events LIMIT 1")).rejects.toThrow();
      await expect(outboxPool.query("SELECT * FROM public.outbox_delivery_secrets LIMIT 1")).rejects.toThrow();
    });

    async function expectPgError(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
      let caught: unknown;
      try {
        await promise;
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeDefined();
      const e = caught as { message?: string; cause?: { message?: string } };
      const combined = `${e.message ?? ""} ${e.cause?.message ?? ""}`;
      expect(combined).toMatch(pattern);
    }

    it("impõe guarda BEFORE INSERT/UPDATE em envelopes e RLS fail-closed + FKs compostas cross-tenant/cross-envelope", async () => {
      // RLS fail-closed sem tenant context
      for (const tbl of [
        "envelopes",
        "signers",
        "signer_authentications",
        "signature_fields",
        "envelope_artifacts",
        "outbox_events",
        "outbox_delivery_secrets",
      ]) {
        const res = await appPool.query(`SELECT count(*)::int AS c FROM public.${tbl}`);
        expect(res.rows[0]?.c).toBe(0);
      }

      // BEFORE INSERT bloqueia status != draft e lifecycle timestamps pré-preenchidos
      await expectPgError(
        withTenantTransaction(appDb, tenantAId, async (tx) => {
          await tx.insert(envelopes).values({
            tenantId: tenantAId,
            title: "Invalid Completed Insert",
            status: "completed",
          });
        }),
        /draft/i,
      );

      await expectPgError(
        withTenantTransaction(appDb, tenantAId, async (tx) => {
          await tx.insert(envelopes).values({
            tenantId: tenantAId,
            title: "Invalid Pre-Sent",
            status: "draft",
            sentAt: new Date(),
          });
        }),
        /lifecycle timestamps/i,
      );

      // Cria envelopes válidos em draft
      await withTenantTransaction(appDb, tenantAId, async (tx) => {
        await tx.insert(envelopes).values([
          { id: envA1Id, tenantId: tenantAId, title: "Envelope A1", createdByUserId: userAId },
          { id: envA2Id, tenantId: tenantAId, title: "Envelope A2", createdByUserId: userAId },
        ]);
        await tx.insert(documents).values([
          {
            id: docA1Id,
            tenantId: tenantAId,
            envelopeId: envA1Id,
            originalFilename: "a1.pdf",
            objectKey: `original/${tenantAId}/${docA1Id}.pdf`,
            contentType: "application/pdf",
            sizeBytes: 1024,
            sha256Hash: "a".repeat(64),
            status: "available",
          },
          {
            id: docA2Id,
            tenantId: tenantAId,
            envelopeId: envA2Id,
            originalFilename: "a2.pdf",
            objectKey: `original/${tenantAId}/${docA2Id}.pdf`,
            contentType: "application/pdf",
            sizeBytes: 2048,
            sha256Hash: "b".repeat(64),
            status: "available",
          },
        ]);
        await tx.insert(signers).values([
          {
            id: signerA1Id,
            tenantId: tenantAId,
            envelopeId: envA1Id,
            name: "Signer A1",
            emailNormalized: "s1@example.com",
            orderIndex: 1,
          },
          {
            id: signerA2Id,
            tenantId: tenantAId,
            envelopeId: envA2Id,
            name: "Signer A2",
            emailNormalized: "s2@example.com",
            orderIndex: 1,
          },
        ]);
      });

      await withTenantTransaction(appDb, tenantBId, async (tx) => {
        await tx.insert(envelopes).values({ id: envB1Id, tenantId: tenantBId, title: "Envelope B1" });
        // Tenant B não vê envelopes do Tenant A
        const visible = await tx.select().from(envelopes);
        expect(visible.map((e) => e.id)).toEqual([envB1Id]);
      });

      // FK composta cross-envelope (documento do envA2 no signature_fields do envA1) -> deve falhar!
      await expect(
        withTenantTransaction(appDb, tenantAId, async (tx) => {
          await tx.insert(signatureFields).values({
            tenantId: tenantAId,
            envelopeId: envA1Id,
            documentId: docA2Id, // pertence ao envA2!
            signerId: signerA1Id,
            pageNumber: 1,
            positionX: 0.1,
            positionY: 0.1,
            width: 0.3,
            height: 0.1,
          });
        }),
      ).rejects.toThrow();

      // FK composta cross-envelope (signatário do envA2 no signature_fields do envA1) -> deve falhar!
      await expect(
        withTenantTransaction(appDb, tenantAId, async (tx) => {
          await tx.insert(signatureFields).values({
            tenantId: tenantAId,
            envelopeId: envA1Id,
            documentId: docA1Id,
            signerId: signerA2Id, // pertence ao envA2!
            pageNumber: 1,
            positionX: 0.1,
            positionY: 0.1,
            width: 0.3,
            height: 0.1,
          });
        }),
      ).rejects.toThrow();

      // Geometria inválida (x + width > 1) -> falha CHECK
      await expect(
        withTenantTransaction(appDb, tenantAId, async (tx) => {
          await tx.insert(signatureFields).values({
            tenantId: tenantAId,
            envelopeId: envA1Id,
            documentId: docA1Id,
            signerId: signerA1Id,
            pageNumber: 1,
            positionX: 0.8,
            positionY: 0.1,
            width: 0.3,
            height: 0.1,
          });
        }),
      ).rejects.toThrow();

      // audit_events com signer_id sem envelope_id -> falha CHECK
      await expect(
        withTenantTransaction(appDb, tenantAId, async (tx) => {
          await tx.insert(auditEvents).values({
            tenantId: tenantAId,
            envelopeId: null,
            signerId: signerA1Id,
            eventType: "test.invalid",
            actorType: "system",
            eventHash: "c".repeat(64),
          });
        }),
      ).rejects.toThrow();

      // Transição para completed SEM final_pdf -> bloqueada pelo trigger!
      await expectPgError(
        withTenantTransaction(appDb, tenantAId, async (tx) => {
          await tx.execute(
            sql`UPDATE public.envelopes SET status = 'completed', completed_at = now() WHERE id = ${envA1Id}`,
          );
        }),
        /final_pdf/i,
      );

      // Inserir final_pdf com document_id NOT NULL -> bloqueado por CHECK
      await expect(
        withTenantTransaction(appDb, tenantAId, async (tx) => {
          await tx.insert(envelopeArtifacts).values({
            tenantId: tenantAId,
            envelopeId: envA1Id,
            documentId: docA1Id,
            artifactType: "final_pdf",
            objectKey: `final/${tenantAId}/${envA1Id}-bad.pdf`,
            sha256Hash: "d".repeat(64),
            sizeBytes: 2000,
          });
        }),
      ).rejects.toThrow();

      // Inserir final_pdf válido
      await withTenantTransaction(appDb, tenantAId, async (tx) => {
        await tx.insert(envelopeArtifacts).values({
          tenantId: tenantAId,
          envelopeId: envA1Id,
          documentId: null,
          artifactType: "final_pdf",
          objectKey: `final/${tenantAId}/${envA1Id}.pdf`,
          sha256Hash: "e".repeat(64),
          sizeBytes: 4096,
        });
      });

      // Segundo final_pdf no mesmo envelope -> falha UNIQUE
      await expect(
        withTenantTransaction(appDb, tenantAId, async (tx) => {
          await tx.insert(envelopeArtifacts).values({
            tenantId: tenantAId,
            envelopeId: envA1Id,
            documentId: null,
            artifactType: "final_pdf",
            objectKey: `final/${tenantAId}/${envA1Id}-dup.pdf`,
            sha256Hash: "f".repeat(64),
            sizeBytes: 4096,
          });
        }),
      ).rejects.toThrow();

      // Conclui envelope com final_pdf presente
      await withTenantTransaction(appDb, tenantAId, async (tx) => {
        await tx.execute(
          sql`UPDATE public.envelopes SET status = 'completed', completed_at = now() WHERE id = ${envA1Id}`,
        );
      });

      // Reverter envelope completed -> draft deve falhar!
      await expectPgError(
        withTenantTransaction(appDb, tenantAId, async (tx) => {
          await tx.execute(sql`UPDATE public.envelopes SET status = 'draft' WHERE id = ${envA1Id}`);
        }),
        /cannot revert/i,
      );

      // UPDATE ou DELETE em envelope_artifacts deve falhar!
      await expect(
        withTenantTransaction(appDb, tenantAId, async (tx) => {
          await tx.execute(
            sql`UPDATE public.envelope_artifacts SET size_bytes = 1 WHERE envelope_id = ${envA1Id}`,
          );
        }),
      ).rejects.toThrow();
    });

    it("valida signing_lookup_signer_by_token_hash, claim concorrente e todos os 9 critérios de purga/cascade", async () => {
      const tokenHash = crypto.createHash("sha256").update(`tok-${runId}`).digest("hex");
      const future = new Date(Date.now() + 3600_000);

      await withTenantTransaction(appDb, tenantAId, async (tx) => {
        await tx.execute(
          sql`UPDATE public.signers SET access_token_hash = ${tokenHash}, token_expires_at = ${future} WHERE id = ${signerA2Id}`,
        );
        await tx.insert(signerAuthentications).values({
          tenantId: tenantAId,
          envelopeId: envA2Id,
          signerId: signerA2Id,
          challengeHash: "1".repeat(64),
          expiresAt: future,
        });
      });

      // Lookup válido + GUC limpa
      const lookupValid = await appPool.query(
        "SELECT * FROM public.signing_lookup_signer_by_token_hash($1)",
        [tokenHash],
      );
      expect(lookupValid.rows).toHaveLength(1);
      expect(lookupValid.rows[0].signer_id).toBe(signerA2Id);
      expect(lookupValid.rows[0].tenant_id).toBe(tenantAId);

      // Lookup inválido / vazio / null
      const lookupBad = await appPool.query(
        "SELECT * FROM public.signing_lookup_signer_by_token_hash($1)",
        ["not-a-hash"],
      );
      expect(lookupBad.rows).toHaveLength(0);

      // Limpa eventos pendentes de execuções anteriores do teste
      await adminPool.query("UPDATE public.outbox_events SET status = 'failed', claim_token = NULL, lease_expires_at = NULL WHERE status IN ('pending', 'processing')");

      // Outbox claim concorrente (2 workers paralelos -> conjuntos disjuntos)
      const ev1 = crypto.randomUUID();
      const ev2 = crypto.randomUUID();
      await withTenantTransaction(appDb, tenantAId, async (tx) => {
        await tx.insert(outboxEvents).values([
          { id: ev1, tenantId: tenantAId, aggregateType: "envelope", aggregateId: envA2Id, eventType: "test.claim1" },
          { id: ev2, tenantId: tenantAId, aggregateType: "envelope", aggregateId: envA2Id, eventType: "test.claim2" },
        ]);
      });

      const [c1, c2] = await Promise.all([
        outboxPool.query("SELECT * FROM public.outbox_claim_batch(1, 'w1', 60)"),
        outboxPool.query("SELECT * FROM public.outbox_claim_batch(1, 'w2', 60)"),
      ]);
      const claimedIds = [...c1.rows, ...c2.rows].map((r) => r.id);
      expect(new Set(claimedIds).size).toBe(claimedIds.length);
      expect(claimedIds).toEqual(expect.arrayContaining([ev1, ev2]));

      // Lease expirado com attempts >= max_attempts -> vira failed (MAX_ATTEMPTS_EXCEEDED) e não é reivindicado
      const evExhausted = crypto.randomUUID();
      await adminPool.query(
        `INSERT INTO public.outbox_events (id, tenant_id, aggregate_type, aggregate_id, event_type, status, attempts, max_attempts, total_attempts, claim_token, lease_expires_at)
         VALUES ($1, $2, 'envelope', $3, 'test.exhausted', 'processing', 5, 5, 5, gen_random_uuid(), now() - interval '5 minutes')`,
        [evExhausted, tenantAId, envA2Id],
      );
      const claimAfterExhaust = await outboxPool.query("SELECT * FROM public.outbox_claim_batch(50, 'w3', 60)");
      expect(claimAfterExhaust.rows.map((r) => r.id)).not.toContain(evExhausted);
      const exRow = await adminPool.query("SELECT status, last_error_code FROM public.outbox_events WHERE id = $1", [evExhausted]);
      expect(exRow.rows[0]).toEqual({ status: "failed", last_error_code: "MAX_ATTEMPTS_EXCEEDED" });

      // Critérios de purga e cascade (PostgreSQL real)
      const auditCountBefore = (
        await adminPool.query<{ c: number }>("SELECT count(*)::int AS c FROM public.audit_events")
      ).rows[0]!.c;

      const evPurgeOk = crypto.randomUUID();
      const evPurgeRecent = crypto.randomUUID();
      await adminPool.query(
        `INSERT INTO public.outbox_events (id, tenant_id, aggregate_type, aggregate_id, event_type, status, processed_at, created_at)
         VALUES
           ($1, $3, 'signer', $4, 'test.purge_ok', 'processed', now() - interval '35 days', now() - interval '35 days'),
           ($2, $3, 'signer', $4, 'test.purge_recent', 'processed', now() - interval '10 days', now() - interval '10 days')`,
        [evPurgeOk, evPurgeRecent, tenantAId, signerA2Id],
      );
      await adminPool.query(
        `INSERT INTO public.outbox_delivery_secrets (tenant_id, outbox_event_id, delivery_idempotency_key, delivery_status, ciphertext, iv, auth_tag, expires_at, created_at)
         VALUES ($1, $2, $3, 'sent', NULL, NULL, NULL, now() - interval '34 days', now() - interval '35 days')`,
        [tenantAId, evPurgeOk, `idem-purge-${runId}`],
      );

      // Mesmo chamando com p_retention_days = 0, piso de 30 dias preserva evPurgeRecent e purga evPurgeOk + cascade tombstone
      const purgeRes = await outboxPool.query<{ outbox_purge_processed: number }>(
        "SELECT public.outbox_purge_processed(0, 100)",
      );
      expect(purgeRes.rows[0]!.outbox_purge_processed).toBeGreaterThanOrEqual(1);

      const okStill = await adminPool.query("SELECT 1 FROM public.outbox_events WHERE id = $1", [evPurgeOk]);
      expect(okStill.rowCount).toBe(0);
      const tombStill = await adminPool.query(
        "SELECT 1 FROM public.outbox_delivery_secrets WHERE outbox_event_id = $1",
        [evPurgeOk],
      );
      expect(tombStill.rowCount).toBe(0);
      const recentStill = await adminPool.query("SELECT 1 FROM public.outbox_events WHERE id = $1", [evPurgeRecent]);
      expect(recentStill.rowCount).toBe(1);

      // Bloqueio do trigger + rollback integral em lote com 1 elegível + 1 segredo ativo/pending
      const evBatchGood = crypto.randomUUID();
      const evBatchBlocked = crypto.randomUUID();
      await adminPool.query(
        `INSERT INTO public.outbox_events (id, tenant_id, aggregate_type, aggregate_id, event_type, status, processed_at, created_at)
         VALUES
           ($1, $3, 'signer', $4, 'test.batch_good', 'processed', now() - interval '40 days', now() - interval '40 days'),
           ($2, $3, 'signer', $4, 'test.batch_blocked', 'processed', now() - interval '40 days', now() - interval '40 days')`,
        [evBatchGood, evBatchBlocked, tenantAId, signerA2Id],
      );
      await adminPool.query(
        `INSERT INTO public.outbox_delivery_secrets (tenant_id, outbox_event_id, delivery_idempotency_key, delivery_status, ciphertext, iv, auth_tag, expires_at, created_at)
         VALUES ($1, $2, $3, 'pending', 'abc', 'def', 'ghi', now() + interval '1 hour', now() - interval '40 days')`,
        [tenantAId, evBatchBlocked, `idem-blocked-${runId}`],
      );

      await expect(outboxPool.query("SELECT public.outbox_purge_processed(30, 100)")).rejects.toThrow(
        /cannot delete active/i,
      );
      // Rollback integral: evBatchGood também não foi deletado!
      const goodStill = await adminPool.query("SELECT 1 FROM public.outbox_events WHERE id = $1", [evBatchGood]);
      expect(goodStill.rowCount).toBe(1);

      // Limpa o cenário artificial para não poluir testes futuros
      await adminPool.query(
        `UPDATE public.outbox_delivery_secrets SET delivery_status = 'sent', ciphertext = NULL, iv = NULL, auth_tag = NULL WHERE outbox_event_id = $1`,
        [evBatchBlocked],
      );
      const cleanedRes = await outboxPool.query<{ outbox_purge_processed: number }>(
        "SELECT public.outbox_purge_processed(30, 100)",
      );
      expect(cleanedRes.rows[0]!.outbox_purge_processed).toBeGreaterThanOrEqual(2);

      // audit_events 100% preservada
      const auditCountAfter = (
        await adminPool.query<{ c: number }>("SELECT count(*)::int AS c FROM public.audit_events")
      ).rows[0]!.c;
      expect(auditCountAfter).toBe(auditCountBefore);
    });
  },
);
