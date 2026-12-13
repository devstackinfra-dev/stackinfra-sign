import { getDb } from "@/infrastructure/database";
import { authenticateSigningOtp } from "@/modules/signers";
import { getClientIp, getOrCreateRequestId, handleDomainError, jsonError, jsonOk } from "@/shared/http";

export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  const requestId = getOrCreateRequestId(request);
  const { token } = await context.params;

  let body: { code?: unknown };
  try {
    body = (await request.json()) as { code?: unknown };
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "Corpo JSON inválido.", requestId);
  }
  if (typeof body.code !== "string" || !/^\d{6}$/.test(body.code.trim())) {
    return jsonError(400, "VALIDATION_ERROR", "Código OTP deve conter 6 dígitos.", requestId);
  }

  try {
    const res = await authenticateSigningOtp(getDb(), token, body.code.trim(), {
      ipAddress: getClientIp(request),
      userAgent: request.headers.get("user-agent"),
    });
    return jsonOk(res, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao validar código OTP.");
  }
}
