import { getDb } from "@/infrastructure/database";
import { confirmAccountEmailVerification } from "@/modules/auth/email-verification.service";
import { getOrCreateRequestId, handleDomainError, jsonError, jsonOk } from "@/shared/http";

export async function POST(request: Request) {
  const requestId = getOrCreateRequestId(request);
  let body: { token?: unknown };
  try {
    body = (await request.json()) as { token?: unknown };
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "Corpo JSON inválido.", requestId);
  }
  if (typeof body.token !== "string" || !body.token.trim()) {
    return jsonError(400, "VALIDATION_ERROR", "Token obrigatório.", requestId);
  }

  try {
    const res = await confirmAccountEmailVerification(getDb(), body.token.trim());
    return jsonOk(res, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao confirmar e-mail da conta.");
  }
}
