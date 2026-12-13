import { getDb } from "@/infrastructure/database";
import { rejectEnvelopeAsSigner } from "@/modules/signers";
import { getClientIp, getOrCreateRequestId, handleDomainError, jsonError, jsonOk } from "@/shared/http";

export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  const requestId = getOrCreateRequestId(request);
  const { token } = await context.params;
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";

  let body: { reason?: unknown };
  try {
    body = (await request.json()) as { reason?: unknown };
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "Corpo JSON inválido.", requestId);
  }
  const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : "Recusado pelo signatário";

  try {
    const res = await rejectEnvelopeAsSigner(getDb(), token, idempotencyKey, {
      reason,
      ipAddress: getClientIp(request),
      userAgent: request.headers.get("user-agent"),
    });
    return jsonOk(res.body, res.status, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao registrar recusa.");
  }
}
