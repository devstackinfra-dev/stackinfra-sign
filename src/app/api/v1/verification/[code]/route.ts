import { getDb } from "@/infrastructure/database";
import { lookupPublicVerification } from "@/modules/verification";
import { getOrCreateRequestId, handleDomainError, jsonOk } from "@/shared/http";

export async function GET(request: Request, context: { params: Promise<{ code: string }> }) {
  const requestId = getOrCreateRequestId(request);
  const { code } = await context.params;

  try {
    const result = await lookupPublicVerification(getDb(), code);
    return jsonOk(result, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao verificar documento.");
  }
}
