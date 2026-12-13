import { NextResponse } from "next/server";
import { type ApiErrorCode, createApiErrorPayload } from "@/shared/errors/api-error";

export function jsonOk<T>(data: T, status = 200, requestId?: string): NextResponse {
  const res = NextResponse.json(data, { status });
  if (requestId) {
    res.headers.set("x-request-id", requestId);
  }
  return res;
}

export function jsonError(
  status: number,
  code: ApiErrorCode,
  message: string,
  requestId: string,
  details?: Record<string, unknown>,
): NextResponse {
  const res = NextResponse.json(createApiErrorPayload(code, message, requestId, details), {
    status,
  });
  res.headers.set("x-request-id", requestId);
  return res;
}
