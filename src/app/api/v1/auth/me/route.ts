import { getDb } from "@/infrastructure/database";
import { getAuthenticatedMe } from "@/modules/auth";
import {
  getOrCreateRequestId,
  getSessionTokenFromHeader,
  jsonError,
  jsonOk,
} from "@/shared/http";

export async function GET(request: Request) {
  const requestId = getOrCreateRequestId(request);

  try {
    const rawToken = getSessionTokenFromHeader(request.headers.get("cookie"));
    const db = getDb();
    const identity = await getAuthenticatedMe(db, rawToken);

    if (!identity) {
      return jsonError(401, "UNAUTHENTICATED", "Sessão inválida ou expirada.", requestId);
    }

    return jsonOk(identity, 200, requestId);
  } catch {
    return jsonError(500, "INTERNAL_ERROR", "Erro interno ao consultar sessão.", requestId);
  }
}
