import crypto from "node:crypto";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { sha256Hex } from "@/infrastructure/crypto";
import {
  auditEvents,
  type Database,
  type DatabaseTransaction,
  documents,
  envelopeArtifacts,
  envelopes,
  idempotencyKeys,
  signatureFields,
  signers,
  withTenantTransaction,
} from "@/infrastructure/database";
import { enqueueOutboxEvent, registerOutboxHandler } from "@/infrastructure/outbox";
import { getDefaultStorageProvider, type StorageProvider } from "@/infrastructure/storage";
import { appendAuditEvent } from "@/modules/audit";
import { AuthDomainError } from "@/modules/auth";
import type { EnvelopeActor } from "@/modules/envelopes";
import { createVerificationRecordInTx } from "@/modules/verification";

export function convertNormalizedToPdfRect(
  pageWidth: number,
  pageHeight: number,
  field: { positionX: number; positionY: number; width: number; height: number },
) {
  const x = field.positionX * pageWidth;
  const width = field.width * pageWidth;
  const height = field.height * pageHeight;
  const y = pageHeight - (field.positionY + field.height) * pageHeight;
  return { x, y, width, height };
}

async function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function sanitizeAscii(text: string): string {
  // StandardFonts (Helvetica/WinAnsi) suporta Latin-1 básico; remove chars fora de 0x20..0xFF
  return text.replace(/[^\x20-\xFF]/g, "?");
}

export async function consolidateEnvelopePdfInTx(
  tx: DatabaseTransaction,
  storage: StorageProvider,
  input: {
    tenantId: string;
    envelopeId: string;
    renewLease?: (extraSeconds?: number) => Promise<boolean>;
  },
): Promise<{ objectKey: string; sha256Hash: string; sizeBytes: number; alreadyFinalized: boolean }> {
  const [env] = await tx
    .select()
    .from(envelopes)
    .where(and(eq(envelopes.tenantId, input.tenantId), eq(envelopes.id, input.envelopeId)))
    .for("update")
    .limit(1);

  if (!env) {
    throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Envelope não encontrado para finalização.");
  }

  // Idempotência: se já existe final_pdf registrado, não gera artefato duplicado
  const existingFinal = await tx
    .select()
    .from(envelopeArtifacts)
    .where(
      and(
        eq(envelopeArtifacts.tenantId, input.tenantId),
        eq(envelopeArtifacts.envelopeId, input.envelopeId),
        eq(envelopeArtifacts.artifactType, "final_pdf"),
      ),
    )
    .limit(1);

  if (existingFinal[0]) {
    const head = await storage.headObject(existingFinal[0].objectKey);
    if (!head.exists) {
      throw new Error("Artefato final_pdf registrado no banco mas ausente no storage.");
    }
    if (env.status === "finalizing") {
      await tx
        .update(envelopes)
        .set({ status: "completed", completedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(envelopes.tenantId, input.tenantId), eq(envelopes.id, input.envelopeId)));
    }
    return {
      objectKey: existingFinal[0].objectKey,
      sha256Hash: existingFinal[0].sha256Hash,
      sizeBytes: existingFinal[0].sizeBytes,
      alreadyFinalized: true,
    };
  }

  if (env.status !== "finalizing") {
    throw new AuthDomainError(
      409,
      "STATE_CONFLICT",
      `Envelope em estado ${env.status} não está elegível para consolidação.`,
    );
  }

  const [envDocs, envSigners, envFields, latestAudit] = await Promise.all([
    tx
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.tenantId, input.tenantId),
          eq(documents.envelopeId, input.envelopeId),
          isNull(documents.deletedAt),
        ),
      )
      .orderBy(asc(documents.createdAt)),
    tx
      .select()
      .from(signers)
      .where(and(eq(signers.tenantId, input.tenantId), eq(signers.envelopeId, input.envelopeId)))
      .orderBy(asc(signers.orderIndex)),
    tx
      .select()
      .from(signatureFields)
      .where(and(eq(signatureFields.tenantId, input.tenantId), eq(signatureFields.envelopeId, input.envelopeId))),
    tx
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.tenantId, input.tenantId), eq(auditEvents.envelopeId, input.envelopeId)))
      .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.id))
      .limit(1),
  ]);

  if (envDocs.length === 0) {
    throw new Error("Nenhum documento original encontrado para consolidação.");
  }

  const signerById = new Map(envSigners.map((s) => [s.id, s]));
  const finalPdf = await PDFDocument.create();
  const font = await finalPdf.embedFont(StandardFonts.Helvetica);
  const boldFont = await finalPdf.embedFont(StandardFonts.HelveticaBold);

  // 1. Copia todas as páginas dos originais (sem modificar originais) e aplica marcações de campo
  for (const doc of envDocs) {
    const stream = await storage.getObjectStream(doc.objectKey);
    const originalBytes = await streamToBuffer(stream);
    const srcPdf = await PDFDocument.load(originalBytes);
    const copiedPages = await finalPdf.copyPages(srcPdf, srcPdf.getPageIndices());

    const docFields = envFields.filter((f) => f.documentId === doc.id);

    for (let pageIdx = 0; pageIdx < copiedPages.length; pageIdx++) {
      const page = copiedPages[pageIdx]!;
      finalPdf.addPage(page);
      const { width: pw, height: ph } = page.getSize();

      const pageFields = docFields.filter((f) => f.pageNumber === pageIdx + 1);
      for (const f of pageFields) {
        const signer = signerById.get(f.signerId);
        const rect = convertNormalizedToPdfRect(pw, ph, f);

        page.drawRectangle({
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          borderColor: rgb(0.06, 0.1, 0.2),
          borderWidth: 1,
          color: rgb(0.95, 0.97, 1),
          opacity: 0.85,
        });

        const label = sanitizeAscii(
          signer
            ? `Assinado por ${signer.name} (${signer.signedAt?.toISOString().slice(0, 19) ?? ""}Z)`
            : "Assinatura Eletrônica Simples",
        );
        page.drawText(label, {
          x: rect.x + 4,
          y: rect.y + Math.max(4, rect.height / 2 - 4),
          size: Math.min(9, Math.max(6, rect.height * 0.28)),
          font: boldFont,
          color: rgb(0.06, 0.1, 0.2),
          maxWidth: Math.max(10, rect.width - 8),
        });
      }
    }
  }

  // 2. Anexa Folha de Evidências (Assinatura Eletrônica Simples)
  const evidencePage = finalPdf.addPage([595.28, 841.89]); // A4
  const completionTimestamp = new Date();
  let y = 790;
  const drawLine = (text: string, options: { bold?: boolean; size?: number; gap?: number } = {}) => {
    const size = options.size ?? 10;
    evidencePage.drawText(sanitizeAscii(text), {
      x: 45,
      y,
      size,
      font: options.bold ? boldFont : font,
      color: rgb(0.08, 0.11, 0.18),
      maxWidth: 505,
    });
    y -= options.gap ?? size + 6;
  };

  drawLine("STACKSIGN — FOLHA DE EVIDÊNCIAS DE ASSINATURA ELETRÔNICA", { bold: true, size: 13, gap: 22 });
  drawLine("Classificação: Assinatura Eletrônica Simples (art. 4º, I, Lei nº 14.063/2020).", { bold: true, size: 9, gap: 14 });
  drawLine("Aviso: Este documento não constitui assinatura eletrônica avançada nem qualificada ICP-Brasil.", { size: 8.5, gap: 20 });

  drawLine(`Envelope: ${env.title}`, { bold: true });
  drawLine(`ID do Envelope: ${env.id}`);
  drawLine(`Consolidação (UTC): ${completionTimestamp.toISOString()}`);
  drawLine(`Âncora da Cadeia de Auditoria: ${latestAudit[0]?.eventHash ?? "N/A"}`, { size: 8.5, gap: 20 });

  drawLine("Documentos Originais (Imutáveis):", { bold: true, size: 11, gap: 16 });
  for (const d of envDocs) {
    drawLine(`- ${d.originalFilename} (${d.sizeBytes} bytes)`, { size: 9, gap: 13 });
    drawLine(`  SHA-256 Original: ${d.sha256Hash ?? "N/A"}`, { size: 8, gap: 16 });
  }

  y -= 6;
  drawLine("Manifestações de Vontade dos Signatários:", { bold: true, size: 11, gap: 16 });
  for (const s of envSigners) {
    drawLine(`${s.orderIndex}. ${s.name} <${s.emailNormalized}>`, { bold: true, size: 9.5, gap: 13 });
    drawLine(
      `   Método: ${s.authMethod} | Autenticado: ${s.authenticatedAt?.toISOString() ?? "-"} | Assinado: ${s.signedAt?.toISOString() ?? "-"}`,
      { size: 8.5, gap: 16 },
    );
  }

  const finalBytes = Buffer.from(await finalPdf.save());
  const expectedSha256 = crypto.createHash("sha256").update(finalBytes).digest("hex");

  // Renova lease antes de persistir no R2
  await input.renewLease?.(120);

  const objectKey = `final/${input.tenantId}/${input.envelopeId}/final.pdf`;
  await storage.putObject({
    objectKey,
    body: finalBytes,
    contentType: "application/pdf",
    contentLength: finalBytes.length,
    sha256Base64: crypto.createHash("sha256").update(finalBytes).digest("base64"),
  });

  // Conferência obrigatória de persistência e SHA-256 no storage antes de marcar completed
  const verifyStream = await storage.getObjectStream(objectKey);
  const storedBytes = await streamToBuffer(verifyStream);
  const storedSha256 = crypto.createHash("sha256").update(storedBytes).digest("hex");
  if (storedSha256 !== expectedSha256) {
    throw new Error("Divergência de SHA-256 ao verificar PDF final persistido no storage.");
  }

  await tx
    .insert(envelopeArtifacts)
    .values({
      tenantId: input.tenantId,
      envelopeId: input.envelopeId,
      documentId: null,
      artifactType: "final_pdf",
      objectKey,
      sha256Hash: storedSha256,
      sizeBytes: storedBytes.length,
      contentType: "application/pdf",
    })
    .onConflictDoNothing();

  await tx
    .update(envelopes)
    .set({
      status: "completed",
      completedAt: completionTimestamp,
      updatedAt: completionTimestamp,
    })
    .where(
      and(
        eq(envelopes.tenantId, input.tenantId),
        eq(envelopes.id, input.envelopeId),
        eq(envelopes.status, "finalizing"),
      ),
    );

  const { code: verificationCode } = await createVerificationRecordInTx(tx, {
    tenantId: input.tenantId,
    envelopeId: input.envelopeId,
    envelopeStatus: "completed",
    finalPdfSha256: storedSha256,
    completedAt: completionTimestamp,
  });

  await appendAuditEvent(tx, {
    tenantId: input.tenantId,
    envelopeId: input.envelopeId,
    eventType: "envelope.completed",
    actorType: "system",
    metadata: {
      final_pdf_object_key: objectKey,
      final_pdf_sha256: storedSha256,
      final_pdf_size_bytes: storedBytes.length,
      verification_code: verificationCode,
    },
  });

  await enqueueOutboxEvent(tx, {
    tenantId: input.tenantId,
    aggregateType: "envelope",
    aggregateId: input.envelopeId,
    eventType: "webhook.dispatch",
    payload: {
      webhook_event: "envelope.completed",
      envelope_id: input.envelopeId,
      status: "completed",
      final_pdf_sha256: storedSha256,
    },
  });

  return {
    objectKey,
    sha256Hash: storedSha256,
    sizeBytes: storedBytes.length,
    alreadyFinalized: false,
  };
}

let pdfHandlerRegistered = false;

export function registerPdfConsolidationOutboxHandler(storage?: StorageProvider): void {
  if (pdfHandlerRegistered && !storage) return;
  pdfHandlerRegistered = true;

  registerOutboxHandler("envelope.finalize_requested", async (ctx) => {
    const provider = storage ?? getDefaultStorageProvider();
    await consolidateEnvelopePdfInTx(ctx.tx, provider, {
      tenantId: ctx.event.tenantId,
      envelopeId: ctx.event.aggregateId,
      renewLease: ctx.renewLease,
    });
  });
}

export async function getEnvelopeFinalDownload(
  db: Database,
  storage: StorageProvider,
  actor: EnvelopeActor,
  envelopeId: string,
) {
  return withTenantTransaction(db, actor.tenantId, async (tx) => {
    const [env] = await tx
      .select()
      .from(envelopes)
      .where(and(eq(envelopes.tenantId, actor.tenantId), eq(envelopes.id, envelopeId)))
      .limit(1);

    if (!env) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Envelope não encontrado.");
    }
    if (actor.role === "member" && env.createdByUserId !== actor.userId) {
      throw new AuthDomainError(403, "FORBIDDEN", "Acesso negado a envelopes de terceiros.");
    }
    if (env.status !== "completed") {
      throw new AuthDomainError(
        409,
        "STATE_CONFLICT",
        "Download do PDF final só é permitido após a conclusão do envelope (status completed).",
      );
    }

    const [artifact] = await tx
      .select()
      .from(envelopeArtifacts)
      .where(
        and(
          eq(envelopeArtifacts.tenantId, actor.tenantId),
          eq(envelopeArtifacts.envelopeId, envelopeId),
          eq(envelopeArtifacts.artifactType, "final_pdf"),
        ),
      )
      .limit(1);

    if (!artifact) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Artefato final não encontrado.");
    }

    const ttlSeconds = Number(process.env.DOCUMENT_DOWNLOAD_URL_TTL_SECONDS ?? 120);
    const filename = `${env.title.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 60) || "envelope"}-assinado.pdf`;
    const downloadUrl = await storage.getSignedDownloadUrl(artifact.objectKey, ttlSeconds, filename);

    await appendAuditEvent(tx, {
      tenantId: actor.tenantId,
      envelopeId,
      eventType: "envelope.downloaded",
      actorType: actor.actorType,
      actorId: actor.userId ?? actor.apiKeyId ?? null,
      metadata: {
        artifact_id: artifact.id,
        sha256_hash: artifact.sha256Hash,
      },
    });

    return {
      envelope_id: envelopeId,
      download_url: downloadUrl,
      filename,
      sha256_hash: artifact.sha256Hash,
      size_bytes: artifact.sizeBytes,
      expires_in_seconds: ttlSeconds,
    };
  });
}

export async function retryEnvelopeFinalization(
  db: Database,
  actor: EnvelopeActor,
  envelopeId: string,
  idempotencyKey: string,
) {
  if (actor.role === "viewer") {
    throw new AuthDomainError(403, "FORBIDDEN", "Papel viewer não pode reprocessar finalização.");
  }
  const key = idempotencyKey.trim();
  if (!key || key.length > 255) {
    throw new AuthDomainError(400, "VALIDATION_ERROR", "Cabeçalho Idempotency-Key obrigatório.");
  }

  const route = `POST:/api/v1/envelopes/${envelopeId}/finalize/retry`;
  const requestHash = sha256Hex(JSON.stringify({ envelopeId, action: "finalize_retry" }));

  return withTenantTransaction(db, actor.tenantId, async (tx) => {
    const existing = await tx
      .select()
      .from(idempotencyKeys)
      .where(
        and(
          eq(idempotencyKeys.tenantId, actor.tenantId),
          eq(idempotencyKeys.route, route),
          eq(idempotencyKeys.idempotencyKey, key),
        ),
      )
      .limit(1);

    if (existing[0]) {
      if (existing[0].requestHash !== requestHash) {
        throw new AuthDomainError(409, "IDEMPOTENCY_CONFLICT", "Idempotency-Key incompatível.");
      }
      return { status: existing[0].responseStatus, body: existing[0].responseBodyJson, replayed: true };
    }

    const [env] = await tx
      .select()
      .from(envelopes)
      .where(and(eq(envelopes.tenantId, actor.tenantId), eq(envelopes.id, envelopeId)))
      .for("update")
      .limit(1);

    if (!env) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Envelope não encontrado.");
    }
    if (actor.role === "member" && env.createdByUserId !== actor.userId) {
      throw new AuthDomainError(403, "FORBIDDEN", "Acesso negado a envelopes de terceiros.");
    }
    if (env.status !== "finalizing") {
      throw new AuthDomainError(
        409,
        "STATE_CONFLICT",
        "Reprocessamento de finalização só é permitido para envelopes em estado finalizing.",
      );
    }

    const { outboxEventId } = await enqueueOutboxEvent(tx, {
      tenantId: actor.tenantId,
      aggregateType: "envelope",
      aggregateId: envelopeId,
      eventType: "envelope.finalize_requested",
      payload: { envelope_id: envelopeId, retry_requested: true },
    });

    await appendAuditEvent(tx, {
      tenantId: actor.tenantId,
      envelopeId,
      eventType: "envelope.finalize_retry_requested",
      actorType: actor.actorType,
      actorId: actor.userId ?? actor.apiKeyId ?? null,
      metadata: { outbox_event_id: outboxEventId },
    });

    const body = { queued: true, envelope_id: envelopeId, outbox_event_id: outboxEventId };
    await tx.execute(sql`
      INSERT INTO public.idempotency_keys (
        tenant_id, route, idempotency_key, request_hash, response_status, response_body_json
      )
      VALUES (${actor.tenantId}, ${route}, ${key}, ${requestHash}, 202, ${JSON.stringify(body)}::jsonb)
      ON CONFLICT (tenant_id, route, idempotency_key) DO NOTHING
    `);

    return { status: 202, body, replayed: false };
  });
}
