import { NextResponse } from "next/server";
import { switchActiveTenant, switchTenantSchema } from "@/modules/tenants";
import {
  buildSessionCookieOptions,
  getClientIp,
  getOrCreateRequestId,
  getSessionCookieName,
  handleDomainError,
  jsonError,
  jsonOk,
  requireSessionAuth,
} from "@/shared/http";

export async function POST(request: Request) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireSessionAuth(request, requestId, { csrf: true });
  if (auth instanceof NextResponse) return auth;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "Corpo JSON inválido.", requestId);
  }

  const parsed = switchTenantSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, "VALIDATION_ERROR", "ID de organização inválido.", requestId);
  }

  try {
    const result = await switchActiveTenant(auth.db, auth.identity, parsed.data.tenantId, {
      ipAddress: getClientIp(request),
      userAgent: request.headers.get("user-agent"),
    });

    const response = jsonOk(result.identity, 200, requestId);
    response.cookies.set(
      getSessionCookieName(),
      result.rawSessionToken,
      buildSessionCookieOptions(result.expiresAt),
    );
    return response;
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao trocar de organização.");
  }
}
