import { getDb } from "@/infrastructure/database";
import { getPublicSigningSession } from "@/modules/signers";
import { getOrCreateRequestId, handleDomainError, jsonOk } from "@/shared/http";

export async function GET(request: Request, context: { params: Promise<{ token: string }> }) {
  const requestId = getOrCreateRequestId(request);
  const { token } = await context.params;

  try {
    const data = await getPublicSigningSession(getDb(), token);
    return jsonOk(data, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao consultar link de assinatura.");
  }
}
