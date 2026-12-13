import { NextResponse } from "next/server";
import { requireEnvelopeAuth } from "@/modules/envelopes/http-actor";
import { retryEnvelopeFinalization } from "@/modules/pdf";
import { getOrCreateRequestId, handleDomainError, jsonOk, parseUuidParam } from "@/shared/http";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireEnvelopeAuth(request, requestId, "envelopes:write", { csrf: true });
  if (auth instanceof NextResponse) return auth;

  const { id } = await context.params;
  const envelopeId = parseUuidParam(id, requestId);
  if (envelopeId instanceof NextResponse) return envelopeId;

  const idempotencyKey = request.headers.get("idempotency-key") ?? "";

  try {
    const res = await retryEnvelopeFinalization(auth.db, auth.actor, envelopeId, idempotencyKey);
    return jsonOk(res.body, res.status, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao reprocessar finalização do envelope.");
  }
}
