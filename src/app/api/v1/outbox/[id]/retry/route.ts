import { NextResponse } from "next/server";
import { retryOutboxEvent } from "@/infrastructure/outbox";
import {
  getOrCreateRequestId,
  handleDomainError,
  jsonError,
  jsonOk,
  parseUuidParam,
  requireSessionAuth,
} from "@/shared/http";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const requestId = getOrCreateRequestId(request);

  // Rejeita explicitamente credencial operacional ou API Key neste endpoint
  if (request.headers.get("x-outbox-secret") || request.headers.get("authorization")) {
    return jsonError(
      403,
      "FORBIDDEN",
      "Retry manual da Outbox é exclusivo para sessão owner/admin do tenant.",
      requestId,
    );
  }

  const auth = await requireSessionAuth(request, requestId, { csrf: true });
  if (auth instanceof NextResponse) return auth;

  if (auth.identity.membership.role !== "owner" && auth.identity.membership.role !== "admin") {
    return jsonError(403, "FORBIDDEN", "Apenas owner ou admin podem reprocessar eventos da Outbox.", requestId);
  }

  const { id } = await context.params;
  const outboxEventId = parseUuidParam(id, requestId);
  if (outboxEventId instanceof NextResponse) return outboxEventId;

  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  if (!idempotencyKey.trim()) {
    return jsonError(400, "VALIDATION_ERROR", "Cabeçalho Idempotency-Key obrigatório.", requestId);
  }

  try {
    const result = await retryOutboxEvent(auth.db, {
      tenantId: auth.identity.tenant.id,
      outboxEventId,
      actorUserId: auth.identity.user.id,
      idempotencyKey,
    });
    return jsonOk(result.body, result.status, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao reprocessar evento da Outbox.");
  }
}
