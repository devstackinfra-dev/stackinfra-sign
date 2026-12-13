import { sha256Hex } from "./tokens";

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export interface AuditHashInput {
  tenantId: string;
  envelopeId: string | null;
  signerId: string | null;
  eventType: string;
  occurredAtIso: string;
  actorType: string;
  actorId: string | null;
  metadata: Record<string, unknown>;
  previousEventHash: string | null;
}

export function computeAuditEventHash(input: AuditHashInput): string {
  return sha256Hex(canonicalJson(input));
}
