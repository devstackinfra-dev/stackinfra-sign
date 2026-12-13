import { NextResponse } from "next/server";
import { getDefaultStorageProvider } from "@/infrastructure/storage";
import { requireEnvelopeAuth } from "@/modules/envelopes/http-actor";
import { getEnvelopeFinalDownload } from "@/modules/pdf";
import { getOrCreateRequestId, handleDomainError, jsonOk, parseUuidParam } from "@/shared/http";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireEnvelopeAuth(request, requestId, "envelopes:read");
  if (auth instanceof NextResponse) return auth;

  const { id } = await context.params;
  const envelopeId = parseUuidParam(id, requestId);
  if (envelopeId instanceof NextResponse) return envelopeId;

  try {
    const res = await getEnvelopeFinalDownload(
      auth.db,
      getDefaultStorageProvider(),
      auth.actor,
      envelopeId,
    );
    return jsonOk(res, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao gerar download do PDF final.");
  }
}
