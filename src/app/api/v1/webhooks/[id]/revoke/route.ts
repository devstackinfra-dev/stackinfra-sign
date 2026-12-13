import { NextResponse } from "next/server";
import { revokeWebhookEndpoint } from "@/modules/webhooks";
import { getOrCreateRequestId, handleDomainError, jsonError, jsonOk, parseUuidParam, requireSessionAuth } from "@/shared/http";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireSessionAuth(request, requestId, { csrf: true });
  if (auth instanceof NextResponse) return auth;

  if (auth.identity.tenant.role !== "owner" && auth.identity.tenant.role !== "admin") {
    return jsonError(403, "FORBIDDEN", "Apenas owner ou admin podem revogar webhooks.", requestId);
  }

  const { id } = await context.params;
  const webhookId = parseUuidParam(id, requestId);
  if (webhookId instanceof NextResponse) return webhookId;

  try {
    const res = await revokeWebhookEndpoint(auth.db, {
      tenantId: auth.identity.tenant.id,
      webhookId,
      actorUserId: auth.identity.user.id,
    });
    return jsonOk(res, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao revogar webhook.");
  }
}
