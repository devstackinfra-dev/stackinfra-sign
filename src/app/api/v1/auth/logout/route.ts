import { getDb } from "@/infrastructure/database";
import { logoutByRawToken } from "@/modules/auth";
import {
  buildClearedSessionCookieOptions,
  getClientIp,
  getOrCreateRequestId,
  getSessionCookieName,
  getSessionTokenFromHeader,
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

  try {
    const rawToken = getSessionTokenFromHeader(request.headers.get("cookie"));
    const db = getDb();
    await logoutByRawToken(db, rawToken, {
      ipAddress: getClientIp(request),
      userAgent: request.headers.get("user-agent"),
    });

    const response = jsonOk({ ok: true }, 200, requestId);
    response.cookies.set(getSessionCookieName(), "", buildClearedSessionCookieOptions());
    return response;
  } catch {
    return jsonError(500, "INTERNAL_ERROR", "Erro interno ao encerrar sessão.", requestId);
  }
}
