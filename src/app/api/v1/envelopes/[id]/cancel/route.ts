import { NextResponse } from "next/server";
import { cancelEnvelope } from "@/modules/envelopes";
import { requireEnvelopeAuth } from "@/modules/envelopes/http-actor";
import { getOrCreateRequestId, handleDomainError, jsonOk, parseUuidParam } from "@/shared/http";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireEnvelopeAuth(request, requestId, "envelopes:write", { csrf: true });
  if (auth instanceof NextResponse) return auth;

  const { id } = await context.params;
  const envelopeId = parseUuidParam(id, requestId);
  if (envelopeId instanceof NextResponse) return envelopeId;

  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  let reason: string | undefined;
  try {
    const text = await request.text();
    if (text.trim()) {
      const parsed = JSON.parse(text) as { reason?: unknown };
      if (typeof parsed.reason === "string") {
        reason = parsed.reason.slice(0, 500);
      }
    }
  } catch {
    // body opcional
  }

  try {
    const res = await cancelEnvelope(auth.db, auth.actor, envelopeId, idempotencyKey, reason);
    return jsonOk(res.body, res.status, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao cancelar envelope.");
  }
}
