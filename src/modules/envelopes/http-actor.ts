import { NextResponse } from "next/server";
import type { Database, TenantRole } from "@/infrastructure/database";
import type { ApiKeyScope } from "@/modules/tenants";
import { jsonError, requireSessionOrApiKey, verifySameOriginCsrf } from "@/shared/http";
import type { EnvelopeActor } from "./envelopes.service";

export async function requireEnvelopeAuth(
  request: Request,
  requestId: string,
  scope: ApiKeyScope,
  options: { csrf?: boolean } = {},
): Promise<{ db: Database; actor: EnvelopeActor } | NextResponse> {
  const auth = await requireSessionOrApiKey(request, requestId, scope);
  if (auth instanceof NextResponse) return auth;

  if (auth.kind === "session") {
    if (options.csrf) {
      const csrf = verifySameOriginCsrf(request);
      if (!csrf.ok) {
        return jsonError(403, "FORBIDDEN", csrf.reason ?? "Origem não autorizada.", requestId);
      }
    }
    return {
      db: auth.db,
      actor: {
        tenantId: auth.identity.tenant.id,
        actorType: "user",
        userId: auth.identity.user.id,
        role: auth.identity.tenant.role as TenantRole,
      },
    };
  }

  return {
    db: auth.db,
    actor: {
      tenantId: auth.tenantId,
      actorType: "api_key",
      userId: null,
      apiKeyId: auth.apiKeyId,
      role: "api_key",
    },
  };
}
