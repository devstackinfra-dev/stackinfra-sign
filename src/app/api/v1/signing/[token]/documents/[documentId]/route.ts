import { and, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { documents, envelopes, getDb, withTenantTransaction } from "@/infrastructure/database";
import { getDefaultStorageProvider } from "@/infrastructure/storage";
import { resolveSignerByRawToken } from "@/modules/signers";
import { getOrCreateRequestId, handleDomainError, jsonError, parseUuidParam } from "@/shared/http";

export async function GET(
  request: Request,
  context: { params: Promise<{ token: string; documentId: string }> },
) {
  const requestId = getOrCreateRequestId(request);
  const { token, documentId } = await context.params;
  const docId = parseUuidParam(documentId, requestId);
  if (docId instanceof NextResponse) return docId;

  try {
    const db = getDb();
    const resolved = await resolveSignerByRawToken(db, token);
    if (resolved.tokenExpiresAt && resolved.tokenExpiresAt.getTime() <= Date.now()) {
      return jsonError(409, "STATE_CONFLICT", "Link de assinatura expirado.", requestId);
    }

    const doc = await withTenantTransaction(db, resolved.tenantId, async (tx) => {
      const [env] = await tx
        .select({ status: envelopes.status, expiresAt: envelopes.expiresAt })
        .from(envelopes)
        .where(and(eq(envelopes.tenantId, resolved.tenantId), eq(envelopes.id, resolved.envelopeId)))
        .limit(1);

      if (!env || (env.expiresAt && env.expiresAt.getTime() <= Date.now())) {
        return null;
      }

      const [found] = await tx
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.tenantId, resolved.tenantId),
            eq(documents.envelopeId, resolved.envelopeId),
            eq(documents.id, docId),
            isNull(documents.deletedAt),
          ),
        )
        .limit(1);
      return found ?? null;
    });

    if (!doc) {
      return jsonError(404, "RESOURCE_NOT_FOUND", "Documento não encontrado neste envelope.", requestId);
    }

    const storage = getDefaultStorageProvider();
    const stream = await storage.getObjectStream(doc.objectKey);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const safeFilename = doc.originalFilename.replace(/["\r\n\\]/g, "_");
    return new NextResponse(Buffer.concat(chunks), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${safeFilename}"`,
        "Cache-Control": "no-store",
        "x-request-id": requestId,
      },
    });
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao visualizar documento.");
  }
}
