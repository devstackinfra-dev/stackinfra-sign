import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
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
import { getOutboxHandlers, processOutboxBatch } from "@/infrastructure/outbox";
import { LocalDevStorageProvider } from "@/infrastructure/storage";
import {
  addSignatureField,
  attachDocumentToEnvelope,
  createEnvelope,
  type EnvelopeActor,
  getEnvelopeDetails,
  sendEnvelope,
} from "@/modules/envelopes";
import {
  clearCapturedTestEmails,
  getCapturedTestEmails,
  registerNotificationOutboxHandlers,
} from "@/modules/notifications";
import {
  consolidateEnvelopePdfInTx,
  convertNormalizedToPdfRect,
  getEnvelopeFinalDownload,
  registerPdfConsolidationOutboxHandler,
  retryEnvelopeFinalization,
} from "@/modules/pdf";
import {
  authenticateSigningOtp,
  CURRENT_CONSENT_VERSION,
  requestSigningOtp,
  signEnvelopeAsSigner,
} from "@/modules/signers";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const testMigrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;
const testOutboxUrl = process.env.TEST_DATABASE_OUTBOX_URL;

describe.skipIf(!testDatabaseUrl || !testMigrationUrl || !testOutboxUrl)(
  "Etapa 4D — Consolidação de PDF Final, Imutabilidade do Original, Download e Finalize/Retry (PostgreSQL real)",
  () => {
    let appPool: Pool;
    let adminPool: Pool;
    let outboxPool: Pool;
    let appDb: Database;
    let outboxDb: Database;
    let storage: LocalDevStorageProvider;

    const runId = crypto.randomUUID().slice(0, 8);
    const tenantId = crypto.randomUUID();
    const ownerId = crypto.randomUUID();
    const docId = crypto.randomUUID();
    const ownerActor: EnvelopeActor = { tenantId, actorType: "user", userId: ownerId, role: "owner" };

    beforeAll(async () => {
      await runMigrations(testMigrationUrl!);
      storage = new LocalDevStorageProvider(path.join(os.tmpdir(), `stacksign-4d-${runId}`));
      registerNotificationOutboxHandlers();
      registerPdfConsolidationOutboxHandler(storage);

      appPool = createDatabasePool(testDatabaseUrl!);
      adminPool = createDatabasePool(testMigrationUrl!);
      outboxPool = createDatabasePool(testOutboxUrl!);
      appDb = createDrizzleClient(appPool);
      outboxDb = createDrizzleClient(outboxPool);

      await appDb.insert(users).values({
        id: ownerId,
        emailNormalized: `o4d-${runId}@stacksign.test`,
        name: "Owner 4D",
      });

      // Gera um PDF real de 1 página e grava em original/
      const pdf = await PDFDocument.create();
      const page = pdf.addPage([595, 842]);
      page.drawText("Contrato Original StackSign 4D", { x: 50, y: 780, size: 16 });
      const originalBytes = Buffer.from(await pdf.save());
      const originalSha = crypto.createHash("sha256").update(originalBytes).digest("hex");
      const objectKey = `original/${tenantId}/${docId}.pdf`;
      await storage.putObject({
        objectKey,
        body: originalBytes,
        contentType: "application/pdf",
        contentLength: originalBytes.length,
      });

      await withTenantTransaction(appDb, tenantId, async (tx) => {
        await tx.insert(tenants).values({ id: tenantId, name: `T4D ${runId}`, slug: `t4d-${runId}` });
        await tx.insert(documents).values({
          id: docId,
          tenantId,
          originalFilename: "contrato-original.pdf",
          objectKey,
          contentType: "application/pdf",
          sizeBytes: originalBytes.length,
          sha256Hash: originalSha,
          status: "available",
        });
      });
    });

    afterAll(async () => {
      if (appPool) await appPool.end();
      if (adminPool) await adminPool.end();
      if (outboxPool) await outboxPool.end();
    });

    it("converte coordenadas normalizadas e executa consolidação completa com folha de evidências, SHA-256, imutabilidade e idempotência", async () => {
      const rect = convertNormalizedToPdfRect(600, 800, {
        positionX: 0.1,
        positionY: 0.25,
        width: 0.5,
        height: 0.1,
      });
      expect(rect.x).toBeCloseTo(60);
      expect(rect.width).toBeCloseTo(300);
      expect(rect.height).toBeCloseTo(80);
      expect(rect.y).toBeCloseTo(800 - 0.35 * 800);

      clearCapturedTestEmails();
      await adminPool.query(
        "UPDATE public.outbox_events SET status = 'failed', claim_token = NULL, lease_expires_at = NULL WHERE status IN ('pending', 'processing')",
      );

      const created = await createEnvelope(
        appDb,
        ownerActor,
        {
          title: "Contrato Final 4D",
          signing_order: "sequential",
          signers: [{ name: "Ana Paula", email: `ana-${runId}@example.com`, auth_method: "email_otp", order: 1 }],
        },
        `c4d-${runId}`,
      );
      const envelopeId = String(created.body.id);
      const signerId = String((created.body.signers as Array<{ id: string }>)[0]!.id);

      await attachDocumentToEnvelope(appDb, ownerActor, envelopeId, docId);
      await addSignatureField(appDb, ownerActor, envelopeId, {
        document_id: docId,
        signer_id: signerId,
        field_type: "signature",
        page_number: 1,
        position_x: 0.1,
        position_y: 0.75,
        width: 0.4,
        height: 0.08,
        required: true,
      });
      await sendEnvelope(appDb, ownerActor, envelopeId, `s4d-${runId}`);

      await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 20 });
      const invite = getCapturedTestEmails().find(
        (m) => m.template === "signer_invite" && m.to === `ana-${runId}@example.com`,
      );
      const token = invite!.text.match(/\/signing\/([A-Za-z0-9_-]+)/)![1]!;

      await requestSigningOtp(appDb, token, `otp4d-${runId}`);
      await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 20 });
      const otpMail = getCapturedTestEmails().find(
        (m) => m.template === "signer_otp" && m.to === `ana-${runId}@example.com`,
      );
      const otp = otpMail!.text.match(/\b(\d{6})\b/)![1]!;
      await authenticateSigningOtp(appDb, token, otp);

      const signed = await signEnvelopeAsSigner(appDb, token, `sign4d-${runId}`, {
        consentAccepted: true,
        consentVersion: CURRENT_CONSENT_VERSION,
      });
      expect(signed.body.envelope_status).toBe("finalizing");

      // Enquanto finalizing, download é bloqueado (409 STATE_CONFLICT)
      await expect(
        getEnvelopeFinalDownload(appDb, storage, ownerActor, envelopeId),
      ).rejects.toMatchObject({ status: 409, code: "STATE_CONFLICT" });

      // finalize/retry funciona enquanto finalizing
      const retryRes = await retryEnvelopeFinalization(appDb, ownerActor, envelopeId, `fin-retry-${runId}`);
      expect(retryRes.status).toBe(202);

      // Outbox processa consolidação do PDF final
      await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 20 });

      const details = await getEnvelopeDetails(appDb, ownerActor, envelopeId);
      expect(details.status).toBe("completed");
      expect(details.artifacts.filter((a) => a.artifact_type === "final_pdf")).toHaveLength(1);

      // Download autorizado após completed
      const dl = await getEnvelopeFinalDownload(appDb, storage, ownerActor, envelopeId);
      expect(dl.sha256_hash).toMatch(/^[a-f0-9]{64}$/);
      expect(dl.size_bytes).toBeGreaterThan(0);

      // Verifica que PDF final tem 2 páginas (1 original + 1 folha de evidências)
      const finalStream = await storage.getObjectStream(`final/${tenantId}/${envelopeId}/final.pdf`);
      const chunks: Buffer[] = [];
      for await (const c of finalStream) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const finalPdfDoc = await PDFDocument.load(Buffer.concat(chunks));
      expect(finalPdfDoc.getPageCount()).toBe(2);

      // Reexecução da consolidação é idempotente e não duplica artefato
      const secondRun = await withTenantTransaction(appDb, tenantId, async (tx) =>
        consolidateEnvelopePdfInTx(tx, storage, { tenantId, envelopeId }),
      );
      expect(secondRun.alreadyFinalized).toBe(true);
      expect(secondRun.sha256Hash).toBe(dl.sha256_hash);

      // finalize/retry após completed falha com 409
      await expect(
        retryEnvelopeFinalization(appDb, ownerActor, envelopeId, `fin-retry-2-${runId}`),
      ).rejects.toMatchObject({ status: 409, code: "STATE_CONFLICT" });
    });
  },
);
