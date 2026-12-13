import { NextResponse } from "next/server";
import { requestAccountEmailVerification } from "@/modules/auth/email-verification.service";
import { getOrCreateRequestId, handleDomainError, jsonOk, requireSessionAuth } from "@/shared/http";

export async function POST(request: Request) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireSessionAuth(request, requestId, { csrf: true });
  if (auth instanceof NextResponse) return auth;

  try {
    const res = await requestAccountEmailVerification(auth.db, {
      tenantId: auth.identity.tenant.id,
      userId: auth.identity.user.id,
    });
    return jsonOk(res, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao solicitar verificação de e-mail.");
  }
}
