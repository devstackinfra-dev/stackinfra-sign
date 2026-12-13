import { NextResponse } from "next/server";
import { revokeApiKey } from "@/modules/tenants";
import {
  getOrCreateRequestId,
  handleDomainError,
  jsonOk,
  parseUuidParam,
  requireSessionAuth,
} from "@/shared/http";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireSessionAuth(request, requestId, { csrf: true });
  if (auth instanceof NextResponse) return auth;

  const { id: rawId } = await context.params;
  const apiKeyId = parseUuidParam(rawId, requestId);
  if (apiKeyId instanceof NextResponse) return apiKeyId;

  try {
    const result = await revokeApiKey(auth.db, auth.identity, apiKeyId);
    return jsonOk({ apiKey: result }, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao revogar API Key.");
  }
}
