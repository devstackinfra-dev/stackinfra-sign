import { NextResponse } from "next/server";
import {
  createInvitation,
  createInvitationSchema,
  listInvitations,
} from "@/modules/members";
import {
  getOrCreateRequestId,
  handleDomainError,
  jsonError,
  jsonOk,
  requireSessionAuth,
} from "@/shared/http";

export async function GET(request: Request) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireSessionAuth(request, requestId);
  if (auth instanceof NextResponse) return auth;

  try {
    const invitations = await listInvitations(auth.db, auth.identity);
    return jsonOk({ invitations }, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao listar convites.");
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

  const parsed = createInvitationSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, "VALIDATION_ERROR", "Dados de convite inválidos.", requestId);
  }

  try {
    const created = await createInvitation(auth.db, auth.identity, parsed.data);
    return jsonOk(created, 201, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao criar convite.");
  }
}
