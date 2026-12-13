import { NextResponse } from "next/server";
import { listUserTenants } from "@/modules/tenants";
import {
  getOrCreateRequestId,
  handleDomainError,
  jsonOk,
  requireSessionAuth,
} from "@/shared/http";

export async function GET(request: Request) {
  const requestId = getOrCreateRequestId(request);
  const auth = await requireSessionAuth(request, requestId);
  if (auth instanceof NextResponse) return auth;

  try {
    const tenants = await listUserTenants(auth.db, auth.identity);
    return jsonOk({ tenants }, 200, requestId);
  } catch (err) {
    return handleDomainError(err, requestId, "Erro ao listar organizações.");
  }
}
