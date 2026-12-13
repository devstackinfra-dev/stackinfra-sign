export interface CsrfCheckResult {
  ok: boolean;
  reason?: string;
}

function normalizeOrigin(raw: string | null): string | null {
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

/**
 * Proteção CSRF baseada em verificação estrita de Origin/Referer + SameSite=Lax.
 * Exige que mutações via browser/cookie venham estritamente da mesma origem
 * configurada em APP_URL (ou da origem local em dev/test).
 */
export function verifySameOriginCsrf(
  request: Request,
  appUrl = process.env.APP_URL ?? "http://localhost:3000",
): CsrfCheckResult {
  const originHeader = request.headers.get("origin");
  const refererHeader = request.headers.get("referer");

  const requestOrigin = normalizeOrigin(originHeader) ?? normalizeOrigin(refererHeader);
  if (!requestOrigin) {
    return { ok: false, reason: "Cabeçalho Origin/Referer ausente." };
  }

  const allowedOrigins = new Set<string>();
  const configuredOrigin = normalizeOrigin(appUrl);
  if (configuredOrigin) {
    allowedOrigins.add(configuredOrigin);
  }

  if (process.env.NODE_ENV !== "production") {
    const reqUrlOrigin = normalizeOrigin(request.url);
    if (reqUrlOrigin) {
      allowedOrigins.add(reqUrlOrigin);
    }
  }

  if (!allowedOrigins.has(requestOrigin)) {
    return { ok: false, reason: "Origem não autorizada para esta operação." };
  }

  return { ok: true };
}
