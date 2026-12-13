import { NextResponse } from "next/server";
import { getEnvelopeAudit } from "@/modules/envelopes";
import { requireEnvelopeAuth } from "@/modules/envelopes/http-actor";
import { getOrCreateRequestId, handleDomainError, jsonOk, parseUuidParam } from "@/shared/http";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireEnvelopeAuth(request, requestId, "envelopes:read");
  if (auth instanceof NextResponse) return auth;

  const { id } = await context.params;
  const envelopeId = parseUuidParam(id, requestId);
  if (envelopeId instanceof NextResponse) return envelopeId;

  try {
    const audit = await getEnvelopeAudit(auth.db, auth.actor, envelopeId);
    return jsonOk(audit, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao consultar auditoria do envelope.");
  }
}
