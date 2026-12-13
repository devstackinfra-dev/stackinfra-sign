import { NextResponse } from "next/server";
import { z } from "zod";
import { type Database, getDb } from "@/infrastructure/database";
import { AuthDomainError, getAuthenticatedMe, type PublicAuthIdentity } from "@/modules/auth";
import { authenticateApiKey, type ApiKeyScope } from "@/modules/tenants";
import { getClientIp } from "./client-ip";
import { getSessionTokenFromHeader } from "./cookies";
import { verifySameOriginCsrf } from "./csrf";
import { jsonError } from "./json-response";

const uuidSchema = z.string().uuid();

export function parseUuidParam(value: string, requestId: string): string | NextResponse {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) {
    return jsonError(400, "VALIDATION_ERROR", "Identificador inválido.", requestId);
  }
  return parsed.data;
}

export async function requireSessionAuth(
  request: Request,
  requestId: string,
  options: { csrf?: boolean } = {},
): Promise<{ db: Database; identity: PublicAuthIdentity } | NextResponse> {
  if (options.csrf) {
    const csrf = verifySameOriginCsrf(request);
    if (!csrf.ok) {
      return jsonError(403, "FORBIDDEN", csrf.reason ?? "Origem não autorizada.", requestId);
    }
  }

  const db = getDb();
  const rawToken = getSessionTokenFromHeader(request.headers.get("cookie"));
  const identity = await getAuthenticatedMe(db, rawToken);
  if (!identity) {
    return jsonError(401, "UNAUTHENTICATED", "Sessão inválida ou expirada.", requestId);
  }

  return { db, identity };
}

export async function requireSessionOrApiKey(
  request: Request,
  requestId: string,
  requiredApiKeyScope: ApiKeyScope,
): Promise<
  | { kind: "session"; db: Database; identity: PublicAuthIdentity }
  | { kind: "api_key"; db: Database; tenantId: string; apiKeyId: string; scopes: string[] }
  | NextResponse
> {
  const db = getDb();
  const authHeader = request.headers.get("authorization");
  if (authHeader?.startsWith("Bearer ")) {
    const rawKey = authHeader.slice("Bearer ".length).trim();
    try {
      const ctx = await authenticateApiKey(db, rawKey, requiredApiKeyScope, getClientIp(request));
      return {
        kind: "api_key",
        db,
        tenantId: ctx.tenantId,
        apiKeyId: ctx.apiKeyId,
        scopes: ctx.scopes,
      };
    } catch (err) {
      if (err instanceof AuthDomainError) {
        return jsonError(err.status, err.code, err.message, requestId);
      }
      return jsonError(500, "INTERNAL_ERROR", "Erro interno ao autenticar API Key.", requestId);
    }
  }

  const rawToken = getSessionTokenFromHeader(request.headers.get("cookie"));
  const identity = await getAuthenticatedMe(db, rawToken);
  if (!identity) {
    return jsonError(401, "UNAUTHENTICATED", "Credenciais ausentes ou inválidas.", requestId);
  }
  return { kind: "session", db, identity };
}

export function handleDomainError(err: unknown, requestId: string, fallbackMessage: string): NextResponse {
  if (err instanceof AuthDomainError) {
    return jsonError(err.status, err.code, err.message, requestId);
  }
  return jsonError(500, "INTERNAL_ERROR", fallbackMessage, requestId);
}
