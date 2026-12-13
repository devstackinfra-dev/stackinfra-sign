import { NextResponse } from "next/server";
import { removeEnvelopeSigner, updateEnvelopeSigner, updateSignerSchema } from "@/modules/envelopes";
import { requireEnvelopeAuth } from "@/modules/envelopes/http-actor";
import { getOrCreateRequestId, handleDomainError, jsonError, jsonOk, parseUuidParam } from "@/shared/http";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; signerId: string }> },
) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireEnvelopeAuth(request, requestId, "envelopes:write", { csrf: true });
  if (auth instanceof NextResponse) return auth;

  const { id, signerId } = await context.params;
  const envelopeId = parseUuidParam(id, requestId);
  if (envelopeId instanceof NextResponse) return envelopeId;
  const parsedSignerId = parseUuidParam(signerId, requestId);
  if (parsedSignerId instanceof NextResponse) return parsedSignerId;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "Corpo JSON inválido.", requestId);
  }

  const parsed = updateSignerSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Dados inválidos.", requestId);
  }

  try {
    const updated = await updateEnvelopeSigner(auth.db, auth.actor, envelopeId, parsedSignerId, parsed.data);
    return jsonOk(updated, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao atualizar signatário.");
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string; signerId: string }> },
) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireEnvelopeAuth(request, requestId, "envelopes:write", { csrf: true });
  if (auth instanceof NextResponse) return auth;

  const { id, signerId } = await context.params;
  const envelopeId = parseUuidParam(id, requestId);
  if (envelopeId instanceof NextResponse) return envelopeId;
  const parsedSignerId = parseUuidParam(signerId, requestId);
  if (parsedSignerId instanceof NextResponse) return parsedSignerId;

  try {
    const res = await removeEnvelopeSigner(auth.db, auth.actor, envelopeId, parsedSignerId);
    return jsonOk(res, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao remover signatário.");
  }
}
