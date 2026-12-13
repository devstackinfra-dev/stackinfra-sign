import { NextResponse } from "next/server";
import {
  type DocumentActor,
  getDocumentMetadata,
  softDeleteDocument,
} from "@/modules/documents";
import {
  getOrCreateRequestId,
  handleDomainError,
  jsonError,
  jsonOk,
  parseUuidParam,
  requireSessionOrApiKey,
  verifySameOriginCsrf,
} from "@/shared/http";

function toActor(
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
    role: "admin",
    userId: null,
  };
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireSessionOrApiKey(request, requestId, "documents:read");
  if (auth instanceof NextResponse) return auth;

  const { id: rawId } = await context.params;
  const documentId = parseUuidParam(rawId, requestId);
  if (documentId instanceof NextResponse) return documentId;

  try {
    const doc = await getDocumentMetadata(auth.db, toActor(auth), documentId);
    return jsonOk({ document: doc }, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao consultar documento.");
  }
}

export async function DELETE(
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

  try {
    const doc = await softDeleteDocument(auth.db, toActor(auth), documentId);
    return jsonOk({ document: doc }, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao excluir documento.");
  }
}
