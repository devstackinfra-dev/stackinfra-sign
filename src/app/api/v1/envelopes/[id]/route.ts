import { NextResponse } from "next/server";
import { getEnvelopeDetails, updateEnvelopeDraft, updateEnvelopeSchema } from "@/modules/envelopes";
import { requireEnvelopeAuth } from "@/modules/envelopes/http-actor";
import { getOrCreateRequestId, handleDomainError, jsonError, jsonOk, parseUuidParam } from "@/shared/http";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireEnvelopeAuth(request, requestId, "envelopes:read");
  if (auth instanceof NextResponse) return auth;

  const { id } = await context.params;
  const envelopeId = parseUuidParam(id, requestId);
  if (envelopeId instanceof NextResponse) return envelopeId;

  try {
    const data = await getEnvelopeDetails(auth.db, auth.actor, envelopeId);
    return jsonOk(data, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao consultar envelope.");
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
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

  const parsed = updateEnvelopeSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Dados inválidos.", requestId);
  }

  try {
    const updated = await updateEnvelopeDraft(auth.db, auth.actor, envelopeId, parsed.data);
    return jsonOk(updated, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao atualizar envelope.");
  }
}
