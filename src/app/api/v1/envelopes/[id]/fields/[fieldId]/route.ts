import { NextResponse } from "next/server";
import { removeSignatureField, updateFieldSchema, updateSignatureField } from "@/modules/envelopes";
import { requireEnvelopeAuth } from "@/modules/envelopes/http-actor";
import { getOrCreateRequestId, handleDomainError, jsonError, jsonOk, parseUuidParam } from "@/shared/http";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; fieldId: string }> },
) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireEnvelopeAuth(request, requestId, "envelopes:write", { csrf: true });
  if (auth instanceof NextResponse) return auth;

  const { id, fieldId } = await context.params;
  const envelopeId = parseUuidParam(id, requestId);
  if (envelopeId instanceof NextResponse) return envelopeId;
  const parsedFieldId = parseUuidParam(fieldId, requestId);
  if (parsedFieldId instanceof NextResponse) return parsedFieldId;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "Corpo JSON inválido.", requestId);
  }

  const parsed = updateFieldSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Dados inválidos.", requestId);
  }

  try {
    const updated = await updateSignatureField(auth.db, auth.actor, envelopeId, parsedFieldId, parsed.data);
    return jsonOk(updated, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao atualizar campo de assinatura.");
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string; fieldId: string }> },
) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireEnvelopeAuth(request, requestId, "envelopes:write", { csrf: true });
  if (auth instanceof NextResponse) return auth;

  const { id, fieldId } = await context.params;
  const envelopeId = parseUuidParam(id, requestId);
  if (envelopeId instanceof NextResponse) return envelopeId;
  const parsedFieldId = parseUuidParam(fieldId, requestId);
  if (parsedFieldId instanceof NextResponse) return parsedFieldId;

  try {
    const res = await removeSignatureField(auth.db, auth.actor, envelopeId, parsedFieldId);
    return jsonOk(res, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao remover campo de assinatura.");
  }
}
