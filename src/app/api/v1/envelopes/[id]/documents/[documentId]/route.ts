import { NextResponse } from "next/server";
import { detachDocumentFromEnvelope } from "@/modules/envelopes";
import { requireEnvelopeAuth } from "@/modules/envelopes/http-actor";
import { getOrCreateRequestId, handleDomainError, jsonOk, parseUuidParam } from "@/shared/http";

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string; documentId: string }> },
) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireEnvelopeAuth(request, requestId, "envelopes:write", { csrf: true });
  if (auth instanceof NextResponse) return auth;

  const { id, documentId } = await context.params;
  const envelopeId = parseUuidParam(id, requestId);
  if (envelopeId instanceof NextResponse) return envelopeId;
  const docId = parseUuidParam(documentId, requestId);
  if (docId instanceof NextResponse) return docId;

  try {
    const res = await detachDocumentFromEnvelope(auth.db, auth.actor, envelopeId, docId);
    return jsonOk(res, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao desassociar documento do envelope.");
  }
}
