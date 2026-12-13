import { NextResponse } from "next/server";
import { getCapturedTestEmails } from "@/modules/notifications";
import { getOrCreateRequestId, jsonError, jsonOk, requireSessionAuth } from "@/shared/http";

/**
 * Endpoint estritamente restrito a desenvolvimento/teste para recuperar e-mails
 * capturados pelo ConsoleFakeEmailProvider sem expor OTPs ou tokens em logs.
 */
export async function GET(request: Request) {
  const requestId = getOrCreateRequestId(request);
  if (process.env.NODE_ENV === "production") {
    return jsonError(404, "RESOURCE_NOT_FOUND", "Recurso não encontrado.", requestId);
  }

  const auth = await requireSessionAuth(request, requestId);
  if (auth instanceof NextResponse) return auth;

  const emails = getCapturedTestEmails()
    .slice()
    .reverse()
    .slice(0, 50);

  return jsonOk({ items: emails }, 200, requestId);
}
