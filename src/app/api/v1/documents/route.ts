import { NextResponse } from "next/server";
import { getDefaultStorageProvider } from "@/infrastructure/storage";
import {
  type DocumentActor,
  DocumentValidationError,
  listDocuments,
  uploadDocumentFromStream,
} from "@/modules/documents";
import {
  extractPdfUploadStream,
  getOrCreateRequestId,
  handleDomainError,
  jsonError,
  jsonOk,
  requireSessionOrApiKey,
  verifySameOriginCsrf,
} from "@/shared/http";
import { parseDocumentPolicyEnv } from "@/shared/validation/env";

function toDocumentActor(
  auth:
    | { kind: "session"; identity: { user: { id: string }; tenant: { id: string; role: string } } }
    | { kind: "api_key"; tenantId: string; apiKeyId: string },
): DocumentActor {
  if (auth.kind === "session") {
    return {
      tenantId: auth.identity.tenant.id,
      actorType: "user",
      actorId: auth.identity.user.id,
      role: auth.identity.tenant.role,
      userId: auth.identity.user.id,
    };
  }
  return {
    tenantId: auth.tenantId,
    actorType: "api_key",
    actorId: auth.apiKeyId,
    role: "admin", // escopo da API Key já foi validado em requireSessionOrApiKey
    userId: null,
  };
}

export async function GET(request: Request) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireSessionOrApiKey(request, requestId, "documents:read");
  if (auth instanceof NextResponse) return auth;

  try {
    const actor = toDocumentActor(auth);
    const docs = await listDocuments(auth.db, actor);
    return jsonOk({ documents: docs }, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao listar documentos.");
  }
}

export async function POST(request: Request) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireSessionOrApiKey(request, requestId, "documents:write");
  if (auth instanceof NextResponse) return auth;

  if (auth.kind === "session") {
    const csrf = verifySameOriginCsrf(request);
    if (!csrf.ok) {
      return jsonError(403, "FORBIDDEN", csrf.reason ?? "Origem não autorizada.", requestId);
    }
  }

  try {
    const policy = parseDocumentPolicyEnv();
    const extracted = await extractPdfUploadStream(request, policy.DOCUMENT_MAX_SIZE_BYTES);
    const idempotencyKey = request.headers.get("idempotency-key")?.trim() || null;

    const result = await uploadDocumentFromStream(
      auth.db,
      getDefaultStorageProvider(),
      toDocumentActor(auth),
      {
        filename: extracted.filename,
        stream: extracted.stream,
        envelopeId: extracted.envelopeId,
        idempotencyKey,
        finalizeMultipart: extracted.finalize,
      },
    );

    return jsonOk({ document: result.document }, result.status, requestId);
  } catch (err) {
    if (err instanceof DocumentValidationError) {
      return jsonError(err.status, err.code, err.message, requestId);
    }
    return handleDomainError(err, requestId, "Erro ao processar upload do documento.");
  }
}
