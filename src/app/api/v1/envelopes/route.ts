import { NextResponse } from "next/server";
import { createEnvelope, createEnvelopeSchema, listEnvelopes, listEnvelopesQuerySchema } from "@/modules/envelopes";
import { requireEnvelopeAuth } from "@/modules/envelopes/http-actor";
import { getOrCreateRequestId, handleDomainError, jsonError, jsonOk } from "@/shared/http";

export async function GET(request: Request) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireEnvelopeAuth(request, requestId, "envelopes:read");
  if (auth instanceof NextResponse) return auth;

  const url = new URL(request.url);
  const parsed = listEnvelopesQuerySchema.safeParse({
    status: url.searchParams.get("status") ?? undefined,
    cursor: url.searchParams.get("cursor") ?? undefined,
    limit: url.searchParams.get("limit") ?? undefined,
  });
  if (!parsed.success) {
    return jsonError(400, "VALIDATION_ERROR", "Parâmetros de consulta inválidos.", requestId);
  }

  try {
    const result = await listEnvelopes(auth.db, auth.actor, parsed.data);
    return jsonOk(result, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao listar envelopes.");
  }
}

export async function POST(request: Request) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireEnvelopeAuth(request, requestId, "envelopes:write", { csrf: true });
  if (auth instanceof NextResponse) return auth;

  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "VALIDATION_ERROR", "Corpo JSON inválido.", requestId);
  }

  const parsed = createEnvelopeSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Dados inválidos.", requestId);
  }

  try {
    const res = await createEnvelope(auth.db, auth.actor, parsed.data, idempotencyKey);
    return jsonOk(res.body, res.status, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao criar envelope.");
  }
}
