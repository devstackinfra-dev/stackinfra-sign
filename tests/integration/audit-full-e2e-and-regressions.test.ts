import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDatabasePool,
  createDrizzleClient,
  type Database,
  documents,
  outboxEvents,
  tenants,
  users,
  webhookDeliveries,
  withTenantTransaction,
} from "@/infrastructure/database";
import { runMigrations } from "@/infrastructure/database/migrate";
import { getOutboxHandlers, processOutboxBatch } from "@/infrastructure/outbox";
import { LocalDevStorageProvider } from "@/infrastructure/storage";
import {
  confirmAccountEmailVerification,
  requestAccountEmailVerification,
} from "@/modules/auth/email-verification.service";
import {
  addSignatureField,
  attachDocumentToEnvelope,
  createEnvelope,
  type EnvelopeActor,
  getEnvelopeAudit,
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
  getEnvelopeFinalDownload,
  registerPdfConsolidationOutboxHandler,
} from "@/modules/pdf";
import {
  authenticateSigningOtp,
  CURRENT_CONSENT_VERSION,
  getPublicSigningSession,
  recordSigningView,
  rejectEnvelopeAsSigner,
  requestSigningOtp,
  signEnvelopeAsSigner,
} from "@/modules/signers";
import { lookupPublicVerification } from "@/modules/verification";
import {
  computeWebhookHmacSignature,
  createWebhookEndpoint,
  registerWebhookOutboxHandler,
} from "@/modules/webhooks";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const testMigrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;
const testOutboxUrl = process.env.TEST_DATABASE_OUTBOX_URL;

describe.skipIf(!testDatabaseUrl || !testMigrationUrl || !testOutboxUrl)(
  "Auditoria Pós-Implementação — E2E 18 Passos, Multi-PDF, Paralelo, Expiração, Falha R2↔PG e Webhooks Retry",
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
    const ownerActor: EnvelopeActor = { tenantId, actorType: "user", userId: ownerId, role: "owner" };

    async function seedPdfDoc(name: string, label: string): Promise<{ id: string; bytes: Buffer; sha256: string; key: string }> {
      const id = crypto.randomUUID();
      const pdf = await PDFDocument.create();
      const page = pdf.addPage([595, 842]);
      page.drawText(label, { x: 40, y: 780, size: 14 });
      const bytes = Buffer.from(await pdf.save());
      const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
      const key = `original/${tenantId}/${id}.pdf`;
      await storage.putObject({ objectKey: key, body: bytes, contentType: "application/pdf", contentLength: bytes.length });
      await withTenantTransaction(appDb, tenantId, async (tx) => {
        await tx.insert(documents).values({
          id,
          tenantId,
          originalFilename: name,
          objectKey: key,
          contentType: "application/pdf",
          sizeBytes: bytes.length,
          sha256Hash: sha256,
          status: "available",
        });
      });
      return { id, bytes, sha256, key };
    }

    beforeAll(async () => {
      await runMigrations(testMigrationUrl!);
      storage = new LocalDevStorageProvider(path.join(os.tmpdir(), `stacksign-audit-${runId}`));
      registerNotificationOutboxHandlers();
      registerPdfConsolidationOutboxHandler(storage);

      appPool = createDatabasePool(testDatabaseUrl!);
      adminPool = createDatabasePool(testMigrationUrl!);
      outboxPool = createDatabasePool(testOutboxUrl!);
      appDb = createDrizzleClient(appPool);
      outboxDb = createDrizzleClient(outboxPool);

      await appDb.insert(users).values({
        id: ownerId,
        emailNormalized: `audit-${runId}@stacksign.test`,
        name: "Auditor Owner",
      });
      await withTenantTransaction(appDb, tenantId, async (tx) => {
        await tx.insert(tenants).values({ id: tenantId, name: `Audit Tenant ${runId}`, slug: `audit-${runId}` });
      });
    });

    afterAll(async () => {
      if (appPool) await appPool.end();
      if (adminPool) await adminPool.end();
      if (outboxPool) await outboxPool.end();
    });

    it("executa os 18 passos completos com 2 PDFs originais, assinatura sequencial, imutabilidade, download assinado e verificação pública", async () => {
      clearCapturedTestEmails();
      await adminPool.query(
        "UPDATE public.outbox_events SET status = 'failed', claim_token = NULL, lease_expires_at = NULL WHERE status IN ('pending', 'processing')",
      );

      // 1-2. Verifica e-mail da conta
      await requestAccountEmailVerification(appDb, { tenantId, userId: ownerId });
      await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 20 });
      const verMail = getCapturedTestEmails().find((m) => m.template === "account_email_verification")!;
      const verToken = decodeURIComponent(verMail.text.match(/token=([^\s]+)/)![1]!);
      expect((await confirmAccountEmailVerification(appDb, verToken)).verified).toBe(true);

      // 3-7. Cria envelope, anexa 2 PDFs, cadastra 2 signatários sequenciais, posiciona campos e envia
      const doc1 = await seedPdfDoc("anexo-1.pdf", "Anexo 1 Original");
      const doc2 = await seedPdfDoc("anexo-2.pdf", "Anexo 2 Original");

      const created = await createEnvelope(
        appDb,
        ownerActor,
        {
          title: "Contrato Multi-PDF 18 Passos",
          signing_order: "sequential",
          signers: [
            { name: "Signatário Um", email: `s1-${runId}@example.com`, auth_method: "email_otp", order: 1 },
            { name: "Signatário Dois", email: `s2-${runId}@example.com`, auth_method: "email_otp", order: 2 },
          ],
        },
        `aud-c1-${runId}`,
      );
      const envelopeId = String(created.body.id);
      const [s1, s2] = created.body.signers as Array<{ id: string }>;

      await attachDocumentToEnvelope(appDb, ownerActor, envelopeId, doc1.id);
      await attachDocumentToEnvelope(appDb, ownerActor, envelopeId, doc2.id);
      await addSignatureField(appDb, ownerActor, envelopeId, {
        document_id: doc1.id,
        signer_id: s1!.id,
        field_type: "signature",
        page_number: 1,
        position_x: 0.1,
        position_y: 0.8,
        width: 0.35,
        height: 0.08,
        required: true,
      });
      await addSignatureField(appDb, ownerActor, envelopeId, {
        document_id: doc2.id,
        signer_id: s2!.id,
        field_type: "signature",
        page_number: 1,
        position_x: 0.5,
        position_y: 0.8,
        width: 0.35,
        height: 0.08,
        required: true,
      });

      await sendEnvelope(appDb, ownerActor, envelopeId, `aud-send1-${runId}`);
      await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 20 });

      // 8-12. Signatário 1 visualiza, OTP, autentica, assina e não consegue assinar novamente
      const inv1 = getCapturedTestEmails().find((m) => m.template === "signer_invite" && m.to === `s1-${runId}@example.com`)!;
      const tok1 = inv1.text.match(/\/signing\/([A-Za-z0-9_-]+)/)![1]!;
      expect((await getPublicSigningSession(appDb, tok1)).documents).toHaveLength(2);
      await recordSigningView(appDb, tok1);
      await requestSigningOtp(appDb, tok1, `aud-otp1-${runId}`);
      await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 20 });
      const otp1 = getCapturedTestEmails()
        .find((m) => m.template === "signer_otp" && m.to === `s1-${runId}@example.com`)!
        .text.match(/\b(\d{6})\b/)![1]!;
      await authenticateSigningOtp(appDb, tok1, otp1);
      const signed1 = await signEnvelopeAsSigner(appDb, tok1, `aud-sign1-${runId}`, {
        consentAccepted: true,
        consentVersion: CURRENT_CONSENT_VERSION,
      });
      expect(signed1.body.envelope_status).toBe("partially_signed");

      // Confirma que Signatário 1 não consegue assinar novamente com nova chave
      await expect(
        signEnvelopeAsSigner(appDb, tok1, `aud-sign1-again-${runId}`, {
          consentAccepted: true,
          consentVersion: CURRENT_CONSENT_VERSION,
        }),
      ).rejects.toMatchObject({ status: 409, code: "STATE_CONFLICT" });

      // 13-15. Signatário 2 é convidado automaticamente, assina e finaliza
      await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 20 });
      const inv2 = getCapturedTestEmails().find((m) => m.template === "signer_invite" && m.to === `s2-${runId}@example.com`)!;
      const tok2 = inv2.text.match(/\/signing\/([A-Za-z0-9_-]+)/)![1]!;
      await requestSigningOtp(appDb, tok2, `aud-otp2-${runId}`);
      await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 20 });
      const otp2 = getCapturedTestEmails()
        .find((m) => m.template === "signer_otp" && m.to === `s2-${runId}@example.com`)!
        .text.match(/\b(\d{6})\b/)![1]!;
      await authenticateSigningOtp(appDb, tok2, otp2);
      const signed2 = await signEnvelopeAsSigner(appDb, tok2, `aud-sign2-${runId}`, {
        consentAccepted: true,
        consentVersion: CURRENT_CONSENT_VERSION,
      });
      expect(signed2.body.envelope_status).toBe("finalizing");

      // Outbox consolida os 2 PDFs + folha de evidências -> 3 páginas
      await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 20 });

      // 16-18. Verifica detalhes, PDF final (3 páginas), imutabilidade dos 2 originais, download assinado e verificação pública
      const details = await getEnvelopeDetails(appDb, ownerActor, envelopeId);
      expect(details.status).toBe("completed");
      expect(details.verification_code).toMatch(/^STK-/);

      const dl = await getEnvelopeFinalDownload(appDb, storage, ownerActor, envelopeId);
      const dlUrl = new URL(dl.download_url);
      expect(
        LocalDevStorageProvider.verifyLocalDownloadSignature(
          dlUrl.searchParams.get("key")!,
          dlUrl.searchParams.get("filename")!,
          Number(dlUrl.searchParams.get("exp")),
          dlUrl.searchParams.get("sig")!,
        ),
      ).toBe(true);
      // Assinatura adulterada falha
      expect(
        LocalDevStorageProvider.verifyLocalDownloadSignature(
          dlUrl.searchParams.get("key")! + "x",
          dlUrl.searchParams.get("filename")!,
          Number(dlUrl.searchParams.get("exp")),
          dlUrl.searchParams.get("sig")!,
        ),
      ).toBe(false);

      const finalStream = await storage.getObjectStream(`final/${tenantId}/${envelopeId}/final.pdf`);
      const finalChunks: Buffer[] = [];
      for await (const c of finalStream) finalChunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const finalDoc = await PDFDocument.load(Buffer.concat(finalChunks));
      expect(finalDoc.getPageCount()).toBe(3); // 2 PDFs originais + 1 folha de evidências

      // Originais permanecem byte-a-byte inalterados
      for (const orig of [doc1, doc2]) {
        const s = await storage.getObjectStream(orig.key);
        const chunks: Buffer[] = [];
        for await (const c of s) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
        expect(crypto.createHash("sha256").update(Buffer.concat(chunks)).digest("hex")).toBe(orig.sha256);
      }

      // Auditoria completa
      const audit = await getEnvelopeAudit(appDb, ownerActor, envelopeId);
      expect(audit.events.map((e) => e.event_type)).toEqual(
        expect.arrayContaining([
          "envelope.created",
          "envelope.sent",
          "envelope.viewed",
          "signer.authenticated",
          "signer.signed",
          "envelope.completed",
          "envelope.downloaded",
        ]),
      );

      // Verificação pública sem PII
      const pub = await lookupPublicVerification(appDb, details.verification_code!);
      expect(pub.valid).toBe(true);
      expect(pub.final_pdf_sha256).toBe(dl.sha256_hash);
    });

    it("valida assinatura paralela (ordem livre), expiração de envelope e recuperação de falha entre R2 e PostgreSQL", async () => {
      clearCapturedTestEmails();
      const docPar = await seedPdfDoc("paralelo.pdf", "Contrato Paralelo");
      const createdPar = await createEnvelope(
        appDb,
        ownerActor,
        {
          title: "Envelope Paralelo",
          signing_order: "parallel",
          signers: [
            { name: "P1", email: `p1-${runId}@example.com`, auth_method: "email_otp", order: 1 },
            { name: "P2", email: `p2-${runId}@example.com`, auth_method: "email_otp", order: 2 },
          ],
        },
        `aud-par-${runId}`,
      );
      const parId = String(createdPar.body.id);
      await attachDocumentToEnvelope(appDb, ownerActor, parId, docPar.id);
      const sentPar = await sendEnvelope(appDb, ownerActor, parId, `aud-par-send-${runId}`);
      expect(sentPar.body.invited_signers).toBe(2); // parallel convida ambos imediatamente
      await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 20 });

      // P2 assina ANTES de P1 (permitido em parallel!)
      const invP2 = getCapturedTestEmails().find((m) => m.to === `p2-${runId}@example.com`)!;
      const tokP2 = invP2.text.match(/\/signing\/([A-Za-z0-9_-]+)/)![1]!;
      await requestSigningOtp(appDb, tokP2, `aud-otp-p2-${runId}`);
      await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 20 });
      const otpP2 = getCapturedTestEmails()
        .find((m) => m.template === "signer_otp" && m.to === `p2-${runId}@example.com`)!
        .text.match(/\b(\d{6})\b/)![1]!;
      await authenticateSigningOtp(appDb, tokP2, otpP2);
      const sP2 = await signEnvelopeAsSigner(appDb, tokP2, `aud-sign-p2-${runId}`, {
        consentAccepted: true,
        consentVersion: CURRENT_CONSENT_VERSION,
      });
      expect(sP2.body.envelope_status).toBe("partially_signed");

      // Simula expiração do envelope -> P1 bloqueado em OTP, sign e reject!
      await adminPool.query("UPDATE public.envelopes SET expires_at = now() - interval '1 minute' WHERE id = $1", [parId]);
      const invP1 = getCapturedTestEmails().find((m) => m.to === `p1-${runId}@example.com`)!;
      const tokP1 = invP1.text.match(/\/signing\/([A-Za-z0-9_-]+)/)![1]!;
      await expect(requestSigningOtp(appDb, tokP1, `aud-otp-p1-exp-${runId}`)).rejects.toMatchObject({
        status: 409,
        code: "STATE_CONFLICT",
      });
      await expect(rejectEnvelopeAsSigner(appDb, tokP1, `aud-rej-p1-exp-${runId}`, { reason: "x" })).rejects.toMatchObject({
        status: 409,
        code: "STATE_CONFLICT",
      });

      // Restaura expiração, P1 assina -> finalizing, simula falha pós-R2 antes do COMMIT e recupera sem duplicar final_pdf!
      await adminPool.query("UPDATE public.envelopes SET expires_at = now() + interval '1 day' WHERE id = $1", [parId]);
      await requestSigningOtp(appDb, tokP1, `aud-otp-p1-ok-${runId}`);
      await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 20 });
      const otpP1 = getCapturedTestEmails()
        .find((m) => m.template === "signer_otp" && m.to === `p1-${runId}@example.com`)!
        .text.match(/\b(\d{6})\b/)![1]!;
      await authenticateSigningOtp(appDb, tokP1, otpP1);
      await signEnvelopeAsSigner(appDb, tokP1, `aud-sign-p1-ok-${runId}`, {
        consentAccepted: true,
        consentVersion: CURRENT_CONSENT_VERSION,
      });

      // Simula falha após gravação no storage (rollback da transação PostgreSQL)
      await expect(
        withTenantTransaction(appDb, tenantId, async (tx) => {
          await consolidateEnvelopePdfInTx(tx, storage, { tenantId, envelopeId: parId });
          throw new Error("Simulated crash between R2 put and PG COMMIT");
        }),
      ).rejects.toThrow("Simulated crash");

      // Envelope ainda em finalizing; reexecução recupera limpamente para completed!
      const beforeRecover = await getEnvelopeDetails(appDb, ownerActor, parId);
      expect(beforeRecover.status).toBe("finalizing");

      const recovered = await withTenantTransaction(appDb, tenantId, async (tx) =>
        consolidateEnvelopePdfInTx(tx, storage, { tenantId, envelopeId: parId }),
      );
      expect(recovered.sha256Hash).toMatch(/^[a-f0-9]{64}$/);
      const afterRecover = await getEnvelopeDetails(appDb, ownerActor, parId);
      expect(afterRecover.status).toBe("completed");
      expect(afterRecover.artifacts.filter((a) => a.artifact_type === "final_pdf")).toHaveLength(1);
    });

    it("dispara webhooks reais via Outbox com HMAC válido, retry em falha e deduplicação por endpoint", async () => {
      await adminPool.query(
        "UPDATE public.outbox_events SET status = 'failed', claim_token = NULL, lease_expires_at = NULL WHERE status IN ('pending', 'processing')",
      );

      const hookOk = await createWebhookEndpoint(appDb, {
        tenantId,
        actorUserId: ownerId,
        url: "https://ok.hooks.example.com/stacksign",
        events: ["envelope.created"],
        dnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      });
      const hookFlaky = await createWebhookEndpoint(appDb, {
        tenantId,
        actorUserId: ownerId,
        url: "https://flaky.hooks.example.com/stacksign",
        events: ["envelope.created"],
        dnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      });

      const calls: Array<{ url: string; sig: string; ts: string; body: string }> = [];
      let flakyAttempt = 0;

      registerWebhookOutboxHandler(async (url, headers, rawBody) => {
        calls.push({
          url,
          sig: headers["X-StackSign-Signature"] ?? "",
          ts: headers["X-StackSign-Timestamp"] ?? "",
          body: rawBody,
        });
        if (url.includes("flaky") && flakyAttempt++ === 0) {
          return { statusCode: 500, responseSnippet: "Internal Error" };
        }
        return { statusCode: 200, responseSnippet: "ok" };
      });

      await createEnvelope(
        appDb,
        ownerActor,
        { title: "Envelope Webhook E2E", signing_order: "sequential" },
        `aud-wh-${runId}`,
      );

      // 1ª tentativa: ok recebe 200 (HMAC verificado), flaky recebe 500 -> evento volta a pending (retried = 1)!
      const batch1 = await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 20 });
      expect(batch1.retried).toBeGreaterThanOrEqual(1);

      const okCall = calls.find((c) => c.url.includes("ok.hooks"))!;
      expect(okCall).toBeDefined();
      expect(okCall.sig).toBe(computeWebhookHmacSignature(hookOk.signing_secret, okCall.ts, okCall.body));

      // Libera available_at para testar o retry imediato
      await adminPool.query(
        "UPDATE public.outbox_events SET available_at = now() - interval '1 second' WHERE tenant_id = $1 AND status = 'pending'",
        [tenantId],
      );

      // 2ª tentativa: ok NÃO é chamado novamente (deduplicado!), flaky recebe 200 -> processed!
      const batch2 = await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 20 });
      expect(batch2.processed).toBeGreaterThanOrEqual(1);

      expect(calls.filter((c) => c.url.includes("ok.hooks"))).toHaveLength(1);
      expect(calls.filter((c) => c.url.includes("flaky.hooks"))).toHaveLength(2);
      const flakyCall = calls.find((c) => c.url.includes("flaky.hooks"))!;
      expect(flakyCall.sig).toBe(computeWebhookHmacSignature(hookFlaky.signing_secret, flakyCall.ts, flakyCall.body));

      const deliveries = await withTenantTransaction(appDb, tenantId, async (tx) =>
        tx.select().from(webhookDeliveries).where(eq(webhookDeliveries.tenantId, tenantId)),
      );
      expect(deliveries.filter((d) => d.status === "delivered")).toHaveLength(2);
      expect(deliveries.filter((d) => d.status === "failed")).toHaveLength(1);

      // Confirma evento outbox final em processed
      const outboxRows = await withTenantTransaction(appDb, tenantId, async (tx) =>
        tx.select().from(outboxEvents).where(eq(outboxEvents.tenantId, tenantId)),
      );
      expect(outboxRows.some((r) => r.eventType === "webhook.dispatch" && r.status === "processed")).toBe(true);
    });
  },
);
