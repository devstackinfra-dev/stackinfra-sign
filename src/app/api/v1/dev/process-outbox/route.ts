import { NextResponse } from "next/server";
import { getDb, getOutboxDb } from "@/infrastructure/database";
import { getOutboxHandlers, processOutboxBatch } from "@/infrastructure/outbox";
import { registerNotificationOutboxHandlers } from "@/modules/notifications";
import { registerPdfConsolidationOutboxHandler } from "@/modules/pdf";
import { registerWebhookOutboxHandler } from "@/modules/webhooks";
import { getOrCreateRequestId, handleDomainError, jsonError, jsonOk, requireSessionAuth } from "@/shared/http";

/**
 * Acionador manual da Outbox exclusivo para testes locais no painel em desenvolvimento.
 * Bloqueado com 404 em produção; nunca expõe OUTBOX_PROCESSOR_SECRET ao navegador.
 */
export async function POST(request: Request) {
  const requestId = getOrCreateRequestId(request);
  if (process.env.NODE_ENV === "production") {
    return jsonError(404, "RESOURCE_NOT_FOUND", "Recurso não encontrado.", requestId);
  }

  const auth = await requireSessionAuth(request, requestId, { csrf: true });
  if (auth instanceof NextResponse) return auth;
  if (auth.identity.tenant.role !== "owner" && auth.identity.tenant.role !== "admin") {
    return jsonError(403, "FORBIDDEN", "Apenas owner ou admin podem acionar a Outbox em dev.", requestId);
  }

  registerNotificationOutboxHandlers();
  registerPdfConsolidationOutboxHandler();
  registerWebhookOutboxHandler();

  try {
    const result = await processOutboxBatch(getOutboxDb(), getDb(), getOutboxHandlers(), {
      limit: 50,
      lockedBy: "stacksign-dev-ui",
    });
    return jsonOk(result, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao processar Outbox em dev.");
  }
}
