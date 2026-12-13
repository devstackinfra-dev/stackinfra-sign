import crypto from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDatabasePool,
  createDrizzleClient,
  type Database,
  documents,
  tenants,
  users,
  withTenantTransaction,
} from "@/infrastructure/database";
import { runMigrations } from "@/infrastructure/database/migrate";
import {
  addSignatureField,
  addSignerToEnvelope,
  attachDocumentToEnvelope,
  cancelEnvelope,
  createEnvelope,
  detachDocumentFromEnvelope,
  type EnvelopeActor,
  getEnvelopeAudit,
  getEnvelopeDetails,
  listEnvelopes,
  removeEnvelopeSigner,
  sendEnvelope,
  updateEnvelopeDraft,
  updateEnvelopeSigner,
  updateSignatureField,
} from "@/modules/envelopes";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const testMigrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

describe.skipIf(!testDatabaseUrl || !testMigrationUrl)(
  "Etapa 4B — Ciclo de Vida de Envelopes, Signatários, Campos, Envio, Cancelamento e RBAC (PostgreSQL real)",
  () => {
    let appPool: Pool;
    let appDb: Database;

    const runId = crypto.randomUUID().slice(0, 8);
    const tenantId = crypto.randomUUID();
    const ownerId = crypto.randomUUID();
    const member1Id = crypto.randomUUID();
    const member2Id = crypto.randomUUID();
    const viewerId = crypto.randomUUID();
    const docId = crypto.randomUUID();

    const ownerActor: EnvelopeActor = { tenantId, actorType: "user", userId: ownerId, role: "owner" };
    const member1Actor: EnvelopeActor = { tenantId, actorType: "user", userId: member1Id, role: "member" };
    const member2Actor: EnvelopeActor = { tenantId, actorType: "user", userId: member2Id, role: "member" };
    const viewerActor: EnvelopeActor = { tenantId, actorType: "user", userId: viewerId, role: "viewer" };

    beforeAll(async () => {
      await runMigrations(testMigrationUrl!);
      appPool = createDatabasePool(testDatabaseUrl!);
      appDb = createDrizzleClient(appPool);

      await appDb.insert(users).values([
        { id: ownerId, emailNormalized: `o4b-${runId}@stacksign.test`, name: "Owner" },
        { id: member1Id, emailNormalized: `m1-4b-${runId}@stacksign.test`, name: "Member 1" },
        { id: member2Id, emailNormalized: `m2-4b-${runId}@stacksign.test`, name: "Member 2" },
        { id: viewerId, emailNormalized: `v4b-${runId}@stacksign.test`, name: "Viewer" },
      ]);

      await withTenantTransaction(appDb, tenantId, async (tx) => {
        await tx.insert(tenants).values({ id: tenantId, name: `T4B ${runId}`, slug: `t4b-${runId}` });
        await tx.insert(documents).values({
          id: docId,
          tenantId,
          originalFilename: "contrato.pdf",
          objectKey: `original/${tenantId}/${docId}.pdf`,
          contentType: "application/pdf",
          sizeBytes: 4096,
          sha256Hash: "a".repeat(64),
          status: "available",
        });
      });
    });

    afterAll(async () => {
      if (appPool) await appPool.end();
    });

    it("executa ciclo completo de rascunho, RBAC estrito de member/viewer, envio idempotente, bloqueio pós-envio e cancelamento", async () => {
      // Viewer não pode criar
      await expect(
        createEnvelope(
          appDb,
          viewerActor,
          { title: "Nope", signing_order: "sequential" },
          `k-v-${runId}`,
        ),
      ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

      // Member 1 cria envelope
      const createKey = `k-create-${runId}`;
      const created = await createEnvelope(
        appDb,
        member1Actor,
        {
          title: "Contrato de Serviços",
          external_reference: "CRM-100",
          signing_order: "sequential",
          signers: [{ name: "João", email: "joao@example.com", auth_method: "email_otp", order: 1 }],
        },
        createKey,
      );
      expect(created.status).toBe(201);
      const envelopeId = String(created.body.id);

      // Idempotência na criação (replay) + conflito com corpo diferente
      const replay = await createEnvelope(
        appDb,
        member1Actor,
        {
          title: "Contrato de Serviços",
          external_reference: "CRM-100",
          signing_order: "sequential",
          signers: [{ name: "João", email: "joao@example.com", auth_method: "email_otp", order: 1 }],
        },
        createKey,
      );
      expect(replay.replayed).toBe(true);
      expect(replay.body.id).toBe(envelopeId);

      await expect(
        createEnvelope(
          appDb,
          member1Actor,
          { title: "Outro Título", signing_order: "sequential" },
          createKey,
        ),
      ).rejects.toMatchObject({ status: 409, code: "IDEMPOTENCY_CONFLICT" });

      // Member 2 NÃO pode ler nem alterar envelope de Member 1
      await expect(getEnvelopeDetails(appDb, member2Actor, envelopeId)).rejects.toMatchObject({
        status: 403,
        code: "FORBIDDEN",
      });
      const listM2 = await listEnvelopes(appDb, member2Actor);
      expect(listM2.items.map((i) => i.id)).not.toContain(envelopeId);

      // Viewer pode ler, mas não editar
      const detailsV = await getEnvelopeDetails(appDb, viewerActor, envelopeId);
      expect(detailsV.id).toBe(envelopeId);
      await expect(
        updateEnvelopeDraft(appDb, viewerActor, envelopeId, { title: "Edit" }),
      ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

      // Member 1 associa documento, adiciona/edita/remove signatário, adiciona/edita campo
      await attachDocumentToEnvelope(appDb, member1Actor, envelopeId, docId);
      const s2 = await addSignerToEnvelope(appDb, member1Actor, envelopeId, {
        name: "Maria",
        email: "maria@example.com",
        auth_method: "email_otp",
        order: 2,
      });
      await updateEnvelopeSigner(appDb, member1Actor, envelopeId, s2.id, { name: "Maria Silva" });

      const s3 = await addSignerToEnvelope(appDb, member1Actor, envelopeId, {
        name: "Temp",
        email: "temp@example.com",
        auth_method: "email_otp",
        order: 3,
      });
      await removeEnvelopeSigner(appDb, member1Actor, envelopeId, s3.id);

      const field = await addSignatureField(appDb, member1Actor, envelopeId, {
        document_id: docId,
        signer_id: s2.id,
        field_type: "signature",
        page_number: 1,
        position_x: 0.1,
        position_y: 0.7,
        width: 0.3,
        height: 0.1,
        required: true,
      });
      await updateSignatureField(appDb, member1Actor, envelopeId, field.id, { position_x: 0.2 });

      // Envio idempotente
      const sent = await sendEnvelope(appDb, member1Actor, envelopeId, `k-send-${runId}`);
      expect(sent.body.status).toBe("pending");
      expect(sent.body.invited_signers).toBe(1); // sequential convida apenas o 1º

      // Pós-envio: bloqueia mutações em documentos, signatários e campos (409 STATE_CONFLICT)
      await expect(detachDocumentFromEnvelope(appDb, member1Actor, envelopeId, docId)).rejects.toMatchObject({
        status: 409,
        code: "STATE_CONFLICT",
      });
      await expect(
        addSignerToEnvelope(appDb, member1Actor, envelopeId, {
          name: "Outro",
          email: "outro@example.com",
          auth_method: "email_otp",
        }),
      ).rejects.toMatchObject({ status: 409, code: "STATE_CONFLICT" });

      // Listagem administrativa não expõe accessTokenHash
      const detailsAfterSend = await getEnvelopeDetails(appDb, ownerActor, envelopeId);
      expect(JSON.stringify(detailsAfterSend)).not.toContain("accessTokenHash");
      expect(JSON.stringify(detailsAfterSend)).not.toContain("access_token_hash");

      // Member 1 NÃO pode cancelar (apenas owner/admin)
      await expect(
        cancelEnvelope(appDb, member1Actor, envelopeId, `k-cancel-m1-${runId}`),
      ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

      // Owner cancela envelope
      const cancelled = await cancelEnvelope(appDb, ownerActor, envelopeId, `k-cancel-owner-${runId}`, "Desistência");
      expect(cancelled.body.status).toBe("cancelled");

      // Auditoria completa registrada
      const audit = await getEnvelopeAudit(appDb, ownerActor, envelopeId);
      expect(audit.events.map((e) => e.event_type)).toEqual([
        "envelope.created",
        "envelope.sent",
        "envelope.cancelled",
      ]);
    });
  },
);
