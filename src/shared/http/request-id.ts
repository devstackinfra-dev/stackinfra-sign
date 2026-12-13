import crypto from "node:crypto";

export function getOrCreateRequestId(request: Request): string {
  const incoming = request.headers.get("x-request-id")?.trim();
  if (incoming && /^[a-zA-Z0-9._-]{8,64}$/.test(incoming)) {
    return incoming;
  }
  return `req_${crypto.randomUUID()}`;
}
