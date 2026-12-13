import { NextResponse } from "next/server";
import { addSignerToEnvelope, createSignerInputSchema } from "@/modules/envelopes";
import { requireEnvelopeAuth } from "@/modules/envelopes/http-actor";
import { getOrCreateRequestId, handleDomainError, jsonError, jsonOk, parseUuidParam } from "@/shared/http";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireEnvelopeAuth(request, requestId, "envelopes:write", { csrf: true });
  if (auth instanceof NextResponse) return auth;

  const { id } = await context.params;
  const envelopeId = parseUuidParam(id, requestId);
  if (envelopeId instanceof NextResponse) return envelopeId;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "Corpo JSON inválido.", requestId);
  }

  const parsed = createSignerInputSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Dados de signatário inválidos.", requestId);
  }

  try {
    const signer = await addSignerToEnvelope(auth.db, auth.actor, envelopeId, parsed.data);
    return jsonOk(signer, 201, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao adicionar signatário.");
  }
}
