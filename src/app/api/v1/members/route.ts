import { NextResponse } from "next/server";
import { listTenantMembers } from "@/modules/members";
import {
  getOrCreateRequestId,
  handleDomainError,
  jsonOk,
  requireSessionOrApiKey,
} from "@/shared/http";

export async function GET(request: Request) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireSessionOrApiKey(request, requestId, "members:read");
  if (auth instanceof NextResponse) return auth;

  try {
    const identity =
      auth.kind === "session"
        ? auth.identity
        : {
            user: { id: auth.apiKeyId, name: "API Key", email: "" },
            tenant: { id: auth.tenantId, name: "", slug: "", role: "viewer" },
            session: { id: auth.apiKeyId, expiresAt: "" },
          };

    const members = await listTenantMembers(auth.db, identity);
    return jsonOk({ members }, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao listar membros.");
  }
}
