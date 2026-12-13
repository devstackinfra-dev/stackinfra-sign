import { desc, eq } from "drizzle-orm";
import { computeAuditEventHash } from "@/infrastructure/crypto";
import { auditEvents, type DatabaseTransaction } from "@/infrastructure/database";

const FORBIDDEN_METADATA_KEYS = new Set([
  "password",
  "passwordhash",
  "password_hash",
  "token",
  "tokenhash",
  "token_hash",
  "cookie",
  "secret",
  "authorization",
]);

function sanitizeMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (FORBIDDEN_METADATA_KEYS.has(key.toLowerCase())) {
      continue;
    }
    clean[key] = value;
  }
  return clean;
}

export interface AppendAuditEventInput {
  tenantId: string;
  envelopeId?: string | null;
  signerId?: string | null;
  eventType: string;
  actorType: "user" | "system" | "signer" | "api_key";
  actorId?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Grava um evento imutável em `audit_events` dentro de uma transação já
 * escopada pelo `tenant_id`, encadeando `previous_event_hash` -> `event_hash`.
 */
export async function appendAuditEvent(
  tx: DatabaseTransaction,
  input: AppendAuditEventInput,
) {
  const previousRows = await tx
    .select({ eventHash: auditEvents.eventHash })
    .from(auditEvents)
    .where(eq(auditEvents.tenantId, input.tenantId))
    .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.id))
    .limit(1);

  const previousEventHash = previousRows[0]?.eventHash ?? null;
  const occurredAt = new Date();
  const safeMetadata = sanitizeMetadata(input.metadata ?? {});

  const eventHash = computeAuditEventHash({
    tenantId: input.tenantId,
    envelopeId: input.envelopeId ?? null,
    signerId: input.signerId ?? null,
    eventType: input.eventType,
    occurredAtIso: occurredAt.toISOString(),
    actorType: input.actorType,
    actorId: input.actorId ?? null,
    metadata: safeMetadata,
    previousEventHash,
  });

  const [inserted] = await tx
    .insert(auditEvents)
    .values({
      tenantId: input.tenantId,
      envelopeId: input.envelopeId ?? null,
      signerId: input.signerId ?? null,
      eventType: input.eventType,
      occurredAt,
      actorType: input.actorType,
      actorId: input.actorId ?? null,
      metadataJson: safeMetadata,
      previousEventHash,
      eventHash,
    })
    .returning();

  return inserted!;
}
