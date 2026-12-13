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
import { getOutboxHandlers, processOutboxBatch } from "@/infrastructure/outbox";
import {
  confirmAccountEmailVerification,
  requestAccountEmailVerification,
} from "@/modules/auth/email-verification.service";
import {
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
  authenticateSigningOtp,
  CURRENT_CONSENT_VERSION,
  getPublicSigningSession,
  recordSigningView,
  rejectEnvelopeAsSigner,
  requestSigningOtp,
  signEnvelopeAsSigner,
} from "@/modules/signers";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const testMigrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;
const testOutboxUrl = process.env.TEST_DATABASE_OUTBOX_URL;

describe.skipIf(!testDatabaseUrl || !testMigrationUrl || !testOutboxUrl)(
  "Etapa 4C — EmailProvider, Verificação de Conta, Assinatura Pública, OTP e Ordem Sequencial (PostgreSQL real)",
  () => {
    let appPool: Pool;
    let adminPool: Pool;
    let outboxPool: Pool;
    let appDb: Database;
    let outboxDb: Database;

    const runId = crypto.randomUUID().slice(0, 8);
    const tenantId = crypto.randomUUID();
    const ownerId = crypto.randomUUID();
    const doc1Id = crypto.randomUUID();
    const doc2Id = crypto.randomUUID();
    const ownerActor: EnvelopeActor = { tenantId, actorType: "user", userId: ownerId, role: "owner" };

    beforeAll(async () => {
      await runMigrations(testMigrationUrl!);
      registerNotificationOutboxHandlers();
      appPool = createDatabasePool(testDatabaseUrl!);
      adminPool = createDatabasePool(testMigrationUrl!);
      outboxPool = createDatabasePool(testOutboxUrl!);
      appDb = createDrizzleClient(appPool);
      outboxDb = createDrizzleClient(outboxPool);

      await appDb.insert(users).values({
        id: ownerId,
        emailNormalized: `o4c-${runId}@stacksign.test`,
        name: "Owner 4C",
      });

      await withTenantTransaction(appDb, tenantId, async (tx) => {
        await tx.insert(tenants).values({ id: tenantId, name: `T4C ${runId}`, slug: `t4c-${runId}` });
        await tx.insert(documents).values([
          {
            id: doc1Id,
            tenantId,
            originalFilename: "doc1.pdf",
            objectKey: `original/${tenantId}/${doc1Id}.pdf`,
            contentType: "application/pdf",
            sizeBytes: 2048,
            sha256Hash: "1".repeat(64),
            status: "available",
          },
          {
            id: doc2Id,
            tenantId,
            originalFilename: "doc2.pdf",
            objectKey: `original/${tenantId}/${doc2Id}.pdf`,
            contentType: "application/pdf",
            sizeBytes: 2048,
            sha256Hash: "2".repeat(64),
            status: "available",
          },
        ]);
      });
    });

    afterAll(async () => {
      if (appPool) await appPool.end();
      if (adminPool) await adminPool.end();
      if (outboxPool) await outboxPool.end();
    });

    it("executa verificação de e-mail da conta separada do OTP e jornada sequencial completa até finalizing", async () => {
      clearCapturedTestEmails();
      await adminPool.query(
        "UPDATE public.outbox_events SET status = 'failed', claim_token = NULL, lease_expires_at = NULL WHERE status IN ('pending', 'processing')",
      );

      // Fluxo 1: verificação de e-mail da conta
      const verReq = await requestAccountEmailVerification(appDb, { tenantId, userId: ownerId });
      expect(verReq.alreadyVerified).toBe(false);
      await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 10 });

      const verifyMail = getCapturedTestEmails().find((m) => m.template === "account_email_verification");
      expect(verifyMail).toBeDefined();
      const verifyTokenMatch = verifyMail!.text.match(/token=([^\s]+)/);
      expect(verifyTokenMatch?.[1]).toBeDefined();
      const confirmed = await confirmAccountEmailVerification(appDb, decodeURIComponent(verifyTokenMatch![1]!));
      expect(confirmed.verified).toBe(true);

      // Fluxo 2: envelope sequencial com 2 signatários
      const created = await createEnvelope(
        appDb,
        ownerActor,
        {
          title: "Contrato Sequencial 4C",
          signing_order: "sequential",
          signers: [
            { name: "Alice", email: `alice-${runId}@example.com`, auth_method: "email_otp", order: 1 },
            { name: "Bob", email: `bob-${runId}@example.com`, auth_method: "email_otp", order: 2 },
          ],
        },
        `c4c-${runId}`,
      );
      const envelopeId = String(created.body.id);
      await attachDocumentToEnvelope(appDb, ownerActor, envelopeId, doc1Id);
      await sendEnvelope(appDb, ownerActor, envelopeId, `s4c-${runId}`);

      // Outbox entrega convite de Alice
      await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 20 });
      const aliceInvite = getCapturedTestEmails().find(
        (m) => m.template === "signer_invite" && m.to === `alice-${runId}@example.com`,
      );
      expect(aliceInvite).toBeDefined();
      const aliceToken = aliceInvite!.text.match(/\/signing\/([A-Za-z0-9_-]+)/)![1]!;

      // Alice acessa, visualiza, pede OTP, autentica e tenta assinar concorrentemente
      const session1 = await getPublicSigningSession(appDb, aliceToken);
      expect(session1.can_sign_now).toBe(true);
      expect(session1.signature_classification).toBe("assinatura_eletronica_simples");

      await recordSigningView(appDb, aliceToken, { ipAddress: "127.0.0.1" });
      await requestSigningOtp(appDb, aliceToken, `otp-a-${runId}`, { ipAddress: "127.0.0.1" });
      await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 20 });

      const aliceOtpMail = getCapturedTestEmails().find(
        (m) => m.template === "signer_otp" && m.to === `alice-${runId}@example.com`,
      );
      const aliceOtp = aliceOtpMail!.text.match(/\b(\d{6})\b/)![1]!;

      // OTP errado falha
      await expect(authenticateSigningOtp(appDb, aliceToken, "000000")).rejects.toMatchObject({
        status: 401,
        code: "UNAUTHENTICATED",
      });

      // OTP correto autentica e é de uso único
      const auth1 = await authenticateSigningOtp(appDb, aliceToken, aliceOtp);
      expect(auth1.authenticated).toBe(true);
      await expect(authenticateSigningOtp(appDb, aliceToken, aliceOtp)).rejects.toMatchObject({
        status: 401,
        code: "UNAUTHENTICATED",
      });

      // Assinatura concorrente (2 requisições simultâneas com chaves diferentes -> apenas 1 sucesso!)
      const signKeyA = `sign-a-${runId}`;
      const [sa1, sa2] = await Promise.all([
        signEnvelopeAsSigner(appDb, aliceToken, signKeyA, {
          consentAccepted: true,
          consentVersion: CURRENT_CONSENT_VERSION,
        }),
        signEnvelopeAsSigner(appDb, aliceToken, signKeyA, {
          consentAccepted: true,
          consentVersion: CURRENT_CONSENT_VERSION,
        }),
      ]);
      expect(sa1.body.envelope_status).toBe("partially_signed");
      expect(sa2.body).toEqual(sa1.body);

      // Outbox entrega convite de Bob (disparado automaticamente após Alice assinar)
      await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 20 });
      const bobInvite = getCapturedTestEmails().find(
        (m) => m.template === "signer_invite" && m.to === `bob-${runId}@example.com`,
      );
      expect(bobInvite).toBeDefined();
      const bobToken = bobInvite!.text.match(/\/signing\/([A-Za-z0-9_-]+)/)![1]!;

      await requestSigningOtp(appDb, bobToken, `otp-b-${runId}`, { ipAddress: "127.0.0.1" });
      await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 20 });
      const bobOtpMail = getCapturedTestEmails().find(
        (m) => m.template === "signer_otp" && m.to === `bob-${runId}@example.com`,
      );
      const bobOtp = bobOtpMail!.text.match(/\b(\d{6})\b/)![1]!;

      await authenticateSigningOtp(appDb, bobToken, bobOtp);
      const bobSigned = await signEnvelopeAsSigner(appDb, bobToken, `sign-b-${runId}`, {
        consentAccepted: true,
        consentVersion: CURRENT_CONSENT_VERSION,
      });
      expect(bobSigned.body.envelope_status).toBe("finalizing");

      const details = await getEnvelopeDetails(appDb, ownerActor, envelopeId);
      expect(details.status).toBe("finalizing");

      // Fluxo de recusa em segundo envelope
      const createdRej = await createEnvelope(
        appDb,
        ownerActor,
        {
          title: "Contrato Recusado",
          signing_order: "parallel",
          signers: [{ name: "Carlos", email: `carlos-${runId}@example.com`, auth_method: "email_otp", order: 1 }],
        },
        `c4c-rej-${runId}`,
      );
      const rejEnvId = String(createdRej.body.id);
      await attachDocumentToEnvelope(appDb, ownerActor, rejEnvId, doc2Id);
      await sendEnvelope(appDb, ownerActor, rejEnvId, `s4c-rej-${runId}`);
      await processOutboxBatch(outboxDb, appDb, getOutboxHandlers(), { limit: 20 });

      const carlosInvite = getCapturedTestEmails().find(
        (m) => m.template === "signer_invite" && m.to === `carlos-${runId}@example.com`,
      );
      const carlosToken = carlosInvite!.text.match(/\/signing\/([A-Za-z0-9_-]+)/)![1]!;
      const rej = await rejectEnvelopeAsSigner(appDb, carlosToken, `rej-${runId}`, {
        reason: "Cláusula incorreta",
      });
      expect(rej.body.envelope_status).toBe("rejected");
    });
  },
);
