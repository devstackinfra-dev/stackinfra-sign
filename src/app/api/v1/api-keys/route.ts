import { NextResponse } from "next/server";
import { createApiKey, createApiKeySchema, listApiKeys } from "@/modules/tenants";
import {
  getOrCreateRequestId,
  handleDomainError,
  jsonError,
  jsonOk,
  requireSessionAuth,
  requireSessionOrApiKey,
} from "@/shared/http";

export async function GET(request: Request) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireSessionOrApiKey(request, requestId, "api_keys:read");
  if (auth instanceof NextResponse) return auth;

  try {
    const identity =
      auth.kind === "session"
        ? auth.identity
        : {
            user: { id: auth.apiKeyId, name: "API Key", email: "" },
            tenant: { id: auth.tenantId, name: "", slug: "", role: "admin" },
            session: { id: auth.apiKeyId, expiresAt: "" },
          };

    const keys = await listApiKeys(auth.db, identity);
    return jsonOk({ apiKeys: keys }, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao listar API Keys.");
  }
}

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

  const parsed = createApiKeySchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, "VALIDATION_ERROR", "Dados inválidos para criar API Key.", requestId);
  }

  try {
    const created = await createApiKey(auth.db, auth.identity, parsed.data);
    return jsonOk(created, 201, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao criar API Key.");
  }
}
