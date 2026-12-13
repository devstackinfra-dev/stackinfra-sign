import { NextResponse } from "next/server";
import { getDefaultStorageProvider } from "@/infrastructure/storage";
import { authorizeDocumentDownload, type DocumentActor } from "@/modules/documents";
import {
  getOrCreateRequestId,
  handleDomainError,
  jsonOk,
  parseUuidParam,
  requireSessionOrApiKey,
} from "@/shared/http";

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
    const result = await authorizeDocumentDownload(
      auth.db,
      getDefaultStorageProvider(),
      actor,
      documentId,
    );
    return jsonOk(result, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao gerar download do documento.");
  }
}
