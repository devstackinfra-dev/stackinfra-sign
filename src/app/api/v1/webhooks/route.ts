import { NextResponse } from "next/server";
import { createWebhookEndpoint, createWebhookSchema, listWebhooks } from "@/modules/webhooks";
import { getOrCreateRequestId, handleDomainError, jsonError, jsonOk, requireSessionAuth } from "@/shared/http";

export async function GET(request: Request) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireSessionAuth(request, requestId);
  if (auth instanceof NextResponse) return auth;

  if (auth.identity.tenant.role !== "owner" && auth.identity.tenant.role !== "admin") {
    return jsonError(403, "FORBIDDEN", "Apenas owner ou admin podem consultar webhooks.", requestId);
  }

  try {
    const items = await listWebhooks(auth.db, auth.identity.tenant.id);
    return jsonOk({ items }, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao listar webhooks.");
  }
}

export async function POST(request: Request) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireSessionAuth(request, requestId, { csrf: true });
  if (auth instanceof NextResponse) return auth;

  if (auth.identity.tenant.role !== "owner" && auth.identity.tenant.role !== "admin") {
    return jsonError(403, "FORBIDDEN", "Apenas owner ou admin podem cadastrar webhooks.", requestId);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "Corpo JSON inválido.", requestId);
  }

  const parsed = createWebhookSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Dados inválidos.", requestId);
  }

  try {
    const created = await createWebhookEndpoint(auth.db, {
      tenantId: auth.identity.tenant.id,
      actorUserId: auth.identity.user.id,
      url: parsed.data.url,
      events: parsed.data.events,
    });
    return jsonOk(created, 201, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao cadastrar webhook.");
  }
}
