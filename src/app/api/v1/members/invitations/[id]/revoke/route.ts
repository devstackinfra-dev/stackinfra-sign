import { NextResponse } from "next/server";
import { revokeInvitation } from "@/modules/members";
import {
  getOrCreateRequestId,
  handleDomainError,
  jsonOk,
  parseUuidParam,
  requireSessionAuth,
} from "@/shared/http";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireSessionAuth(request, requestId, { csrf: true });
  if (auth instanceof NextResponse) return auth;

  const { id: rawId } = await context.params;
  const invitationId = parseUuidParam(rawId, requestId);
  if (invitationId instanceof NextResponse) return invitationId;

  try {
    const result = await revokeInvitation(auth.db, auth.identity, invitationId);
    return jsonOk({ invitation: result }, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao revogar convite.");
  }
}
