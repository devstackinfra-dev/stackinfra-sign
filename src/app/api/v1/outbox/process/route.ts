import { timingSafeEqualSecret } from "@/infrastructure/crypto";
import { getDb, getOutboxDb } from "@/infrastructure/database";
import { getOutboxHandlers, processOutboxBatch } from "@/infrastructure/outbox";
import { registerNotificationOutboxHandlers } from "@/modules/notifications";
import { registerPdfConsolidationOutboxHandler } from "@/modules/pdf";
import { registerWebhookOutboxHandler } from "@/modules/webhooks";
import { getOrCreateRequestId, handleDomainError, jsonError, jsonOk } from "@/shared/http";

export async function POST(request: Request) {
  registerNotificationOutboxHandlers();
  registerPdfConsolidationOutboxHandler();
  registerWebhookOutboxHandler();
  const requestId = getOrCreateRequestId(request);

  // Bloqueia sessões e API Keys de tenant; aceita exclusivamente X-Outbox-Secret
  const providedSecret = request.headers.get("x-outbox-secret");
  const expectedSecret = process.env.OUTBOX_PROCESSOR_SECRET;
  if (!expectedSecret || !timingSafeEqualSecret(providedSecret, expectedSecret)) {
    return jsonError(401, "UNAUTHENTICATED", "Credencial operacional da Outbox inválida.", requestId);
  }

  let limit = 20;
  try {
    const raw = await request.text();
    if (raw.trim()) {
      const parsed = JSON.parse(raw) as { limit?: unknown };
      if (typeof parsed.limit === "number" && Number.isInteger(parsed.limit)) {
        limit = Math.min(Math.max(parsed.limit, 1), 50);
      }
    }
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "Corpo JSON inválido.", requestId);
  }

  try {
    const result = await processOutboxBatch(getOutboxDb(), getDb(), getOutboxHandlers(), {
      limit,
      lockedBy: `stacksign-web-${process.pid}`,
    });
    return jsonOk(result, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao processar lote da Outbox.");
  }
}
