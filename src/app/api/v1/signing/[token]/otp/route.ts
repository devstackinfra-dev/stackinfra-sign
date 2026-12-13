import { getDb } from "@/infrastructure/database";
import { requestSigningOtp } from "@/modules/signers";
import { getClientIp, getOrCreateRequestId, handleDomainError, jsonOk } from "@/shared/http";

export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  const requestId = getOrCreateRequestId(request);
  const { token } = await context.params;
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";

  try {
    const res = await requestSigningOtp(getDb(), token, idempotencyKey, {
      ipAddress: getClientIp(request),
    });
    return jsonOk(res.body, res.status, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao solicitar código de verificação.");
  }
}
