import { NextResponse } from "next/server";
import { getDefaultStorageProvider } from "@/infrastructure/storage";
import {
  type DocumentActor,
  DocumentValidationError,
  retryFailedDocumentUpload,
} from "@/modules/documents";
import {
  extractPdfUploadStream,
  getOrCreateRequestId,
  handleDomainError,
  jsonError,
  jsonOk,
  parseUuidParam,
  requireSessionOrApiKey,
  verifySameOriginCsrf,
} from "@/shared/http";
import { parseDocumentPolicyEnv } from "@/shared/validation/env";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireSessionOrApiKey(request, requestId, "documents:write");
  if (auth instanceof NextResponse) return auth;

  if (auth.kind === "session") {
    const csrf = verifySameOriginCsrf(request);
    if (!csrf.ok) {
      return jsonError(403, "FORBIDDEN", csrf.reason ?? "Origem não autorizada.", requestId);
    }
  }

  const { id: rawId } = await context.params;
  const documentId = parseUuidParam(rawId, requestId);
  if (documentId instanceof NextResponse) return documentId;

  const actor: DocumentActor =
    auth.kind === "session"
      ? {
          tenantId: auth.identity.tenant.id,
          actorType: "user",
          actorId: auth.identity.user.id,
          role: auth.identity.tenant.role,
          userId: auth.identity.user.id,
        }
      : {
          tenantId: auth.tenantId,
          actorType: "api_key",
          actorId: auth.apiKeyId,
          role: "admin",
          userId: null,
        };

  try {
    const policy = parseDocumentPolicyEnv();
    const extracted = await extractPdfUploadStream(request, policy.DOCUMENT_MAX_SIZE_BYTES);
    const idempotencyKey = request.headers.get("idempotency-key")?.trim() || null;

    const result = await retryFailedDocumentUpload(
      auth.db,
      getDefaultStorageProvider(),
      actor,
      documentId,
      {
        filename: extracted.filename,
        stream: extracted.stream,
        idempotencyKey,
        finalizeMultipart: extracted.finalize,
      },
    );

    return jsonOk({ document: result.document }, result.status, requestId);
  } catch (err) {
    if (err instanceof DocumentValidationError) {
      return jsonError(err.status, err.code, err.message, requestId);
    }
    return handleDomainError(err, requestId, "Erro ao reenviar documento.");
  }
}
