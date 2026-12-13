import { getDb } from "@/infrastructure/database";
import { recordSigningView } from "@/modules/signers";
import { getClientIp, getOrCreateRequestId, handleDomainError, jsonOk } from "@/shared/http";

export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  const requestId = getOrCreateRequestId(request);
  const { token } = await context.params;

  try {
    const res = await recordSigningView(getDb(), token, {
      ipAddress: getClientIp(request),
      userAgent: request.headers.get("user-agent"),
    });
    return jsonOk(res, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao registrar visualização.");
  }
}
