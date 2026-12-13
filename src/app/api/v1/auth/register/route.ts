import { getDb } from "@/infrastructure/database";
import {
  AuthDomainError,
  registerSchema,
  registerWithInitialTenant,
} from "@/modules/auth";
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

  const parsed = registerSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, "VALIDATION_ERROR", "Dados de cadastro inválidos.", requestId, {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }

  try {
    const db = getDb();
    const { identity, rawSessionToken, expiresAt } = await registerWithInitialTenant(
      db,
      parsed.data,
      {
        ipAddress: getClientIp(request),
        userAgent: request.headers.get("user-agent"),
      },
    );

    const response = jsonOk(identity, 201, requestId);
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
    return jsonError(500, "INTERNAL_ERROR", "Erro interno ao processar cadastro.", requestId);
  }
}
