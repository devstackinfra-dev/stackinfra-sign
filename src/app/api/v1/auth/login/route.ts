import { getDb } from "@/infrastructure/database";
import { AuthDomainError, loginSchema, loginWithPassword } from "@/modules/auth";
import {
  buildSessionCookieOptions,
  getClientIp,
  getOrCreateRequestId,
  getSessionCookieName,
  jsonError,
  jsonOk,
  verifySameOriginCsrf,
} from "@/shared/http";

export async function POST(request: Request) {
  const requestId = getOrCreateRequestId(request);

  const csrf = verifySameOriginCsrf(request);
  if (!csrf.ok) {
    return jsonError(403, "FORBIDDEN", csrf.reason ?? "Origem não autorizada.", requestId);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "Corpo JSON inválido.", requestId);
  }

  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, "VALIDATION_ERROR", "Credenciais em formato inválido.", requestId);
  }

  try {
    const db = getDb();
    const { identity, rawSessionToken, expiresAt } = await loginWithPassword(db, parsed.data, {
      ipAddress: getClientIp(request),
      userAgent: request.headers.get("user-agent"),
    });

    const response = jsonOk(identity, 200, requestId);
    response.cookies.set(
      getSessionCookieName(),
      rawSessionToken,
      buildSessionCookieOptions(expiresAt),
    );
    return response;
  } catch (err) {
    if (err instanceof AuthDomainError) {
      return jsonError(err.status, err.code, err.message, requestId);
    }
    return jsonError(500, "INTERNAL_ERROR", "Erro interno ao autenticar.", requestId);
  }
}
