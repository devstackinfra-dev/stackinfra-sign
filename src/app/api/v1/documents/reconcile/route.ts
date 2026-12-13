import { NextResponse } from "next/server";
import { z } from "zod";
import { getDefaultStorageProvider } from "@/infrastructure/storage";
import { reconcileTenantDocuments } from "@/modules/documents";
import { assertPermission } from "@/modules/members";
import {
  getOrCreateRequestId,
  handleDomainError,
  jsonError,
  jsonOk,
  requireSessionOrApiKey,
  verifySameOriginCsrf,
} from "@/shared/http";

const reconcileBodySchema = z.object({
  staleThresholdMinutes: z.number().int().min(1).max(1440).default(15),
});

export async function POST(request: Request) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireSessionOrApiKey(request, requestId, "documents:write");
  if (auth instanceof NextResponse) return auth;

  if (auth.kind === "session") {
    const csrf = verifySameOriginCsrf(request);
    if (!csrf.ok) {
      return jsonError(403, "FORBIDDEN", csrf.reason ?? "Origem não autorizada.", requestId);
    }
  }

  const tenantId = auth.kind === "session" ? auth.identity.tenant.id : auth.tenantId;
  const role = auth.kind === "session" ? auth.identity.tenant.role : "admin";

  try {
    assertPermission(role, "documents:delete");

    let staleThresholdMinutes = 15;
    const rawText = await request.text();
    if (rawText.trim()) {
      const parsed = reconcileBodySchema.safeParse(JSON.parse(rawText));
      if (!parsed.success) {
        return jsonError(400, "VALIDATION_ERROR", "Parâmetros de reconciliação inválidos.", requestId);
      }
      staleThresholdMinutes = parsed.data.staleThresholdMinutes;
    }

    const reconciliation = await reconcileTenantDocuments(
      auth.db,
      getDefaultStorageProvider(),
      tenantId,
      staleThresholdMinutes,
    );

    return jsonOk({ reconciliation }, 200, requestId);
  } catch (err) {
    if (err instanceof SyntaxError) {
      return jsonError(400, "VALIDATION_ERROR", "JSON inválido.", requestId);
    }
    return handleDomainError(err, requestId, "Erro ao reconciliar documentos do tenant.");
  }
}
