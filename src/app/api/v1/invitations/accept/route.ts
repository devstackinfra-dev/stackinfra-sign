import { NextResponse } from "next/server";
import { acceptInvitation, acceptInvitationSchema } from "@/modules/members";
import {
  getOrCreateRequestId,
  handleDomainError,
  jsonError,
  jsonOk,
  requireSessionAuth,
} from "@/shared/http";

export async function POST(request: Request) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireSessionAuth(request, requestId, { csrf: true });
  if (auth instanceof NextResponse) return auth;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "Corpo JSON inválido.", requestId);
  }

  const parsed = acceptInvitationSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, "VALIDATION_ERROR", "Token de convite inválido.", requestId);
  }

  try {
    const result = await acceptInvitation(auth.db, auth.identity, parsed.data.token);
    return jsonOk(result, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao aceitar convite.");
  }
}
