import { and, eq } from "drizzle-orm";
import { type DatabaseTransaction, idempotencyKeys } from "@/infrastructure/database";
import { AuthDomainError } from "@/modules/auth";

export async function findIdempotencyReplay(
  tx: DatabaseTransaction,
  input: {
    tenantId: string;
    route: string;
    idempotencyKey: string;
    requestHash: string;
  },
): Promise<{ status: number; body: Record<string, unknown> } | null> {
  const [existing] = await tx
    .select({
      requestHash: idempotencyKeys.requestHash,
      responseStatus: idempotencyKeys.responseStatus,
      responseBodyJson: idempotencyKeys.responseBodyJson,
    })
    .from(idempotencyKeys)
    .where(
      and(
        eq(idempotencyKeys.tenantId, input.tenantId),
        eq(idempotencyKeys.route, input.route),
        eq(idempotencyKeys.idempotencyKey, input.idempotencyKey),
      ),
    )
    .limit(1);

  if (!existing) return null;

  if (existing.requestHash !== input.requestHash) {
    throw new AuthDomainError(
      409,
      "IDEMPOTENCY_CONFLICT",
      "Idempotency-Key já utilizada com payload diferente.",
    );
  }

  return {
    status: existing.responseStatus,
    body: existing.responseBodyJson,
  };
}

export async function recordIdempotencyResult(
  tx: DatabaseTransaction,
  input: {
    tenantId: string;
    route: string;
    idempotencyKey: string;
    requestHash: string;
    responseStatus: number;
    responseBody: Record<string, unknown>;
  },
): Promise<{ recorded: boolean }> {
  const inserted = await tx
    .insert(idempotencyKeys)
    .values({
      tenantId: input.tenantId,
      route: input.route,
      idempotencyKey: input.idempotencyKey,
      requestHash: input.requestHash,
      responseStatus: input.responseStatus,
      responseBodyJson: input.responseBody,
    })
    .onConflictDoNothing()
    .returning({ id: idempotencyKeys.id });

  return { recorded: inserted.length > 0 };
}
