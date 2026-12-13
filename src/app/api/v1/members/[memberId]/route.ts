import { NextResponse } from "next/server";
import {
  removeTenantMember,
  updateMemberSchema,
  updateTenantMember,
} from "@/modules/members";
import {
  getOrCreateRequestId,
  handleDomainError,
  jsonError,
  jsonOk,
  parseUuidParam,
  requireSessionAuth,
} from "@/shared/http";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ memberId: string }> },
) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireSessionAuth(request, requestId, { csrf: true });
  if (auth instanceof NextResponse) return auth;

  const { memberId: rawMemberId } = await context.params;
  const memberId = parseUuidParam(rawMemberId, requestId);
  if (memberId instanceof NextResponse) return memberId;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "Corpo JSON inválido.", requestId);
  }

  const parsed = updateMemberSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, "VALIDATION_ERROR", "Dados inválidos para atualizar membro.", requestId);
  }

  try {
    const updated = await updateTenantMember(auth.db, auth.identity, memberId, parsed.data);
    return jsonOk({ member: updated }, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao atualizar membro.");
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ memberId: string }> },
) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireSessionAuth(request, requestId, { csrf: true });
  if (auth instanceof NextResponse) return auth;

  const { memberId: rawMemberId } = await context.params;
  const memberId = parseUuidParam(rawMemberId, requestId);
  if (memberId instanceof NextResponse) return memberId;

  try {
    const result = await removeTenantMember(auth.db, auth.identity, memberId);
    return jsonOk(result, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao remover membro.");
  }
}
