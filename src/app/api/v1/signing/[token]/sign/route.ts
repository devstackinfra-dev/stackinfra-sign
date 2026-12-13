import { getDb } from "@/infrastructure/database";
import { signEnvelopeAsSigner } from "@/modules/signers";
import { getClientIp, getOrCreateRequestId, handleDomainError, jsonError, jsonOk } from "@/shared/http";

export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  const requestId = getOrCreateRequestId(request);
  const { token } = await context.params;
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";

  let body: { consent_accepted?: unknown; consent_version?: unknown };
  try {
    body = (await request.json()) as { consent_accepted?: unknown; consent_version?: unknown };
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "Corpo JSON inválido.", requestId);
  }

  try {
    const res = await signEnvelopeAsSigner(getDb(), token, idempotencyKey, {
      consentAccepted: body.consent_accepted === true,
      consentVersion: typeof body.consent_version === "string" ? body.consent_version : "",
      ipAddress: getClientIp(request),
      userAgent: request.headers.get("user-agent"),
    });
    return jsonOk(res.body, res.status, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao registrar assinatura.");
  }
}
