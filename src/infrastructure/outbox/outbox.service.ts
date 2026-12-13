import crypto from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { decryptDeliverySecret, encryptDeliverySecret } from "@/infrastructure/crypto";
import {
  type Database,
  type DatabaseTransaction,
  idempotencyKeys,
  type OutboxAggregateType,
  outboxDeliverySecrets,
  outboxEvents,
  withTenantTransaction,
} from "@/infrastructure/database";
import { appendAuditEvent } from "@/modules/audit";
import { AuthDomainError } from "@/modules/auth";

export interface ClaimedOutboxEvent {
  id: string;
  tenantId: string;
  aggregateType: OutboxAggregateType;
  aggregateId: string;
  eventType: string;
  payloadJson: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
  claimToken: string;
  leaseExpiresAt: Date;
}

export interface OutboxHandlerContext {
  db: Database;
  tx: DatabaseTransaction;
  event: ClaimedOutboxEvent;
  decryptedSecret: string | null;
  deliveryIdempotencyKey: string | null;
  renewLease: (extraSeconds?: number) => Promise<boolean>;
}

export type OutboxEventHandler = (ctx: OutboxHandlerContext) => Promise<void>;

export interface EnqueueOutboxInput {
  tenantId: string;
  aggregateType: OutboxAggregateType;
  aggregateId: string;
  eventType: string;
  payload?: Record<string, unknown>;
  maxAttempts?: number;
  availableAt?: Date;
  ephemeralSecret?: {
    plaintext: string;
    deliveryIdempotencyKey: string;
    expiresAt: Date;
    keyVersion?: number;
  };
}

export async function enqueueOutboxEvent(
  tx: DatabaseTransaction,
  input: EnqueueOutboxInput,
): Promise<{ outboxEventId: string }> {
  const [inserted] = await tx
    .insert(outboxEvents)
    .values({
      tenantId: input.tenantId,
      aggregateType: input.aggregateType,
      aggregateId: input.aggregateId,
      eventType: input.eventType,
      payloadJson: input.payload ?? {},
      maxAttempts: input.maxAttempts ?? 5,
      availableAt: input.availableAt ?? new Date(),
    })
    .returning({ id: outboxEvents.id });

  const outboxEventId = inserted!.id;

  if (input.ephemeralSecret) {
    const encrypted = encryptDeliverySecret(input.ephemeralSecret.plaintext, {
      keyVersion: input.ephemeralSecret.keyVersion ?? 1,
      aad: `${input.tenantId}:${outboxEventId}`,
    });
    await tx.insert(outboxDeliverySecrets).values({
      tenantId: input.tenantId,
      outboxEventId,
      deliveryIdempotencyKey: input.ephemeralSecret.deliveryIdempotencyKey,
      deliveryStatus: "pending",
      keyVersion: encrypted.keyVersion,
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      expiresAt: input.ephemeralSecret.expiresAt,
    });
  }

  return { outboxEventId };
}

export async function renewOutboxLease(
  tx: DatabaseTransaction,
  tenantId: string,
  eventId: string,
  claimToken: string,
  extraSeconds = 120,
): Promise<boolean> {
  const clamped = Math.min(Math.max(Math.trunc(extraSeconds), 30), 600);
  const res = await tx.execute(sql`
    UPDATE public.outbox_events
    SET lease_expires_at = now() + make_interval(secs => ${clamped})
    WHERE tenant_id = ${tenantId}
      AND id = ${eventId}
      AND status = 'processing'
      AND claim_token = ${claimToken}
    RETURNING id
  `);
  return res.rows.length > 0;
}

export interface ProcessOutboxBatchResult {
  claimed: number;
  processed: number;
  retried: number;
  failed: number;
}

export async function processOutboxBatch(
  outboxDb: Database,
  appDb: Database,
  handlers: ReadonlyMap<string, OutboxEventHandler>,
  options: { limit?: number; lockedBy?: string; leaseSeconds?: number } = {},
): Promise<ProcessOutboxBatchResult> {
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 20), 1), 50);
  const lockedBy = options.lockedBy ?? "stacksign-web";
  const leaseSeconds = Math.min(Math.max(Math.trunc(options.leaseSeconds ?? 120), 30), 600);

  const claimedRes = await outboxDb.execute(sql`
    SELECT id, tenant_id, aggregate_type, aggregate_id, event_type,
           payload_json, attempts, max_attempts, claim_token, lease_expires_at
    FROM public.outbox_claim_batch(${limit}, ${lockedBy}, ${leaseSeconds})
  `);

  const claimedEvents: ClaimedOutboxEvent[] = claimedRes.rows.map((row) => {
    const r = row as Record<string, unknown>;
    return {
      id: String(r.id),
      tenantId: String(r.tenant_id),
      aggregateType: String(r.aggregate_type) as OutboxAggregateType,
      aggregateId: String(r.aggregate_id),
      eventType: String(r.event_type),
      payloadJson: (r.payload_json as Record<string, unknown>) ?? {},
      attempts: Number(r.attempts),
      maxAttempts: Number(r.max_attempts),
      claimToken: String(r.claim_token),
      leaseExpiresAt: new Date(String(r.lease_expires_at)),
    };
  });

  let processed = 0;
  let retried = 0;
  let failed = 0;

  for (const event of claimedEvents) {
    const handler = handlers.get(event.eventType);
    try {
      if (!handler) {
        throw Object.assign(new Error(`No outbox handler for ${event.eventType}`), {
          errorCode: "UNKNOWN_EVENT_TYPE",
          fatal: true,
        });
      }

      // 1. Pre-load encrypted secret (if any) under tenant RLS
      const secretInfo = await withTenantTransaction(appDb, event.tenantId, async (tx) => {
        const rows = await tx
          .select()
          .from(outboxDeliverySecrets)
          .where(
            and(
              eq(outboxDeliverySecrets.tenantId, event.tenantId),
              eq(outboxDeliverySecrets.outboxEventId, event.id),
            ),
          )
          .limit(1);

        const secretRow = rows[0];
        if (!secretRow) return { hasSecret: false as const, expired: false as const, plaintext: null, deliveryIdempotencyKey: null };

        if (secretRow.expiresAt.getTime() <= Date.now() || !secretRow.ciphertext || !secretRow.iv || !secretRow.authTag) {
          return { hasSecret: true as const, expired: true as const, plaintext: null, deliveryIdempotencyKey: secretRow.deliveryIdempotencyKey };
        }

        await tx
          .update(outboxDeliverySecrets)
          .set({ deliveryStatus: "sending" })
          .where(
            and(
              eq(outboxDeliverySecrets.tenantId, event.tenantId),
              eq(outboxDeliverySecrets.id, secretRow.id),
            ),
          );

        const plaintext = decryptDeliverySecret(
          {
            keyVersion: secretRow.keyVersion,
            ciphertext: secretRow.ciphertext,
            iv: secretRow.iv,
            authTag: secretRow.authTag,
          },
          { aad: `${event.tenantId}:${event.id}` },
        );

        return {
          hasSecret: true as const,
          expired: false as const,
          plaintext,
          deliveryIdempotencyKey: secretRow.deliveryIdempotencyKey,
        };
      });

      if (secretInfo.hasSecret && secretInfo.expired) {
        throw Object.assign(new Error("Ephemeral delivery secret expired"), {
          errorCode: "DELIVERY_SECRET_EXPIRED",
          fatal: true,
        });
      }

      // 2. Execute handler and finalize with fencing inside tenant transaction
      const finalized = await withTenantTransaction(appDb, event.tenantId, async (tx) => {
        await handler({
          db: appDb,
          tx,
          event,
          decryptedSecret: secretInfo.plaintext,
          deliveryIdempotencyKey: secretInfo.deliveryIdempotencyKey,
          renewLease: (secs) => renewOutboxLease(tx, event.tenantId, event.id, event.claimToken, secs),
        });

        const updated = await tx.execute(sql`
          UPDATE public.outbox_events
          SET status = 'processed',
              processed_at = now(),
              claim_token = NULL,
              lease_expires_at = NULL,
              locked_by = NULL,
              last_error_code = NULL
          WHERE tenant_id = ${event.tenantId}
            AND id = ${event.id}
            AND status = 'processing'
            AND claim_token = ${event.claimToken}
          RETURNING id
        `);

        if (updated.rows.length === 0) {
          return false;
        }

        if (secretInfo.hasSecret) {
          await tx
            .update(outboxDeliverySecrets)
            .set({
              deliveryStatus: "sent",
              ciphertext: null,
              iv: null,
              authTag: null,
              consumedAt: new Date(),
            })
            .where(
              and(
                eq(outboxDeliverySecrets.tenantId, event.tenantId),
                eq(outboxDeliverySecrets.outboxEventId, event.id),
              ),
            );
        }
        return true;
      });

      if (finalized) {
        processed++;
      }
    } catch (err) {
      const errObj = err as { errorCode?: string; fatal?: boolean };
      const errorCode = (errObj.errorCode ?? "HANDLER_ERROR").slice(0, 128);
      const isExhausted = Boolean(errObj.fatal) || event.attempts >= event.maxAttempts;

      await withTenantTransaction(appDb, event.tenantId, async (tx) => {
        if (isExhausted) {
          const finalCode = event.attempts >= event.maxAttempts && !errObj.fatal
            ? "MAX_ATTEMPTS_EXCEEDED"
            : errorCode;

          const updated = await tx.execute(sql`
            UPDATE public.outbox_events
            SET status = 'failed',
                last_error_code = ${finalCode},
                claim_token = NULL,
                lease_expires_at = NULL,
                locked_by = NULL
            WHERE tenant_id = ${event.tenantId}
              AND id = ${event.id}
              AND status = 'processing'
              AND claim_token = ${event.claimToken}
            RETURNING id
          `);

          if (updated.rows.length > 0) {
            await tx
              .update(outboxDeliverySecrets)
              .set({
                deliveryStatus: "failed",
                ciphertext: null,
                iv: null,
                authTag: null,
                consumedAt: new Date(),
              })
              .where(
                and(
                  eq(outboxDeliverySecrets.tenantId, event.tenantId),
                  eq(outboxDeliverySecrets.outboxEventId, event.id),
                ),
              );
            failed++;
          }
        } else {
          const backoffSeconds = Math.min(3600, Math.pow(2, event.attempts) * 15);
          const updated = await tx.execute(sql`
            UPDATE public.outbox_events
            SET status = 'pending',
                available_at = now() + make_interval(secs => ${backoffSeconds}),
                last_error_code = ${errorCode},
                claim_token = NULL,
                lease_expires_at = NULL,
                locked_by = NULL
            WHERE tenant_id = ${event.tenantId}
              AND id = ${event.id}
              AND status = 'processing'
              AND claim_token = ${event.claimToken}
            RETURNING id
          `);

          if (updated.rows.length > 0) {
            await tx
              .update(outboxDeliverySecrets)
              .set({ deliveryStatus: "pending" })
              .where(
                and(
                  eq(outboxDeliverySecrets.tenantId, event.tenantId),
                  eq(outboxDeliverySecrets.outboxEventId, event.id),
                  eq(outboxDeliverySecrets.deliveryStatus, "sending"),
                ),
              );
            retried++;
          }
        }
      });
    }
  }

  return { claimed: claimedEvents.length, processed, retried, failed };
}

export async function purgeProcessedOutboxEvents(
  outboxDb: Database,
  retentionDays = 30,
  batchLimit = 500,
): Promise<number> {
  const res = await outboxDb.execute(sql`
    SELECT public.outbox_purge_processed(${retentionDays}, ${batchLimit}) AS deleted_count
  `);
  return Number((res.rows[0] as { deleted_count?: number } | undefined)?.deleted_count ?? 0);
}

export interface RetryOutboxEventInput {
  tenantId: string;
  outboxEventId: string;
  actorUserId: string;
  idempotencyKey: string;
  requestPayload?: Record<string, unknown>;
  /** Hook opcional exclusivo para testes de falha induzida após INSERT idempotency_keys */
  _testHookAfterIdempotencyInsert?: () => void;
}

export interface RetryOutboxEventResult {
  status: number;
  body: Record<string, unknown>;
  replayed: boolean;
}

const OUTBOX_RETRY_ROUTE = "POST:/api/v1/outbox/{id}/retry";

function computeRetryRequestHash(outboxEventId: string, payload: Record<string, unknown> = {}): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ outboxEventId, payload }))
    .digest("hex");
}

/**
 * Fluxo transacional definitivo de 8 passos (READ COMMITTED):
 * 1) Fast-path idempotency_keys
 * 2) SELECT outbox_events FOR UPDATE
 * 3) Reconsulta idempotency_keys imediatamente após lock (ANTES de validar status!)
 * 4) Se encontrou -> replay ou 409 IDEMPOTENCY_CONFLICT
 * 5) Validações de domínio (failed, retry_count < 20, sem outbox_delivery_secrets)
 * 6) INSERT idempotency_keys ON CONFLICT DO NOTHING RETURNING id
 * 7) Se inseriu -> UPDATE outbox_events + appendAuditEvent + COMMIT atômico
 * 8) Se 0 linhas -> relê vencedor e retorna replay ou 409 IDEMPOTENCY_CONFLICT
 */
export async function retryOutboxEvent(
  appDb: Database,
  input: RetryOutboxEventInput,
): Promise<RetryOutboxEventResult> {
  const key = input.idempotencyKey.trim();
  if (!key || key.length > 255) {
    throw new AuthDomainError(400, "VALIDATION_ERROR", "Cabeçalho Idempotency-Key obrigatório.");
  }

  const requestHash = computeRetryRequestHash(input.outboxEventId, input.requestPayload);

  return withTenantTransaction(appDb, input.tenantId, async (tx) => {
    const findKey = async () => {
      const rows = await tx
        .select({
          requestHash: idempotencyKeys.requestHash,
          responseStatus: idempotencyKeys.responseStatus,
          responseBodyJson: idempotencyKeys.responseBodyJson,
        })
        .from(idempotencyKeys)
        .where(
          and(
            eq(idempotencyKeys.tenantId, input.tenantId),
            eq(idempotencyKeys.route, OUTBOX_RETRY_ROUTE),
            eq(idempotencyKeys.idempotencyKey, key),
          ),
        )
        .limit(1);
      return rows[0] ?? null;
    };

    // Passo 1: Fast-path
    const fastExisting = await findKey();
    if (fastExisting) {
      if (fastExisting.requestHash !== requestHash) {
        throw new AuthDomainError(
          409,
          "IDEMPOTENCY_CONFLICT",
          "Idempotency-Key já utilizada para outra requisição.",
        );
      }
      return {
        status: fastExisting.responseStatus,
        body: fastExisting.responseBodyJson,
        replayed: true,
      };
    }

    // Passo 2: Lock do evento
    const lockedRes = await tx.execute(sql`
      SELECT id, status, attempts, max_attempts, retry_count, total_attempts, last_error_code
      FROM public.outbox_events
      WHERE tenant_id = ${input.tenantId} AND id = ${input.outboxEventId}
      FOR UPDATE
    `);

    if (lockedRes.rows.length === 0) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Evento da Outbox não encontrado.");
    }

    // Passo 3 e 4: Reconsulta obrigatória de idempotency_keys ANTES de qualquer validação de estado
    const postLockExisting = await findKey();
    if (postLockExisting) {
      if (postLockExisting.requestHash !== requestHash) {
        throw new AuthDomainError(
          409,
          "IDEMPOTENCY_CONFLICT",
          "Idempotency-Key já utilizada para outra requisição.",
        );
      }
      return {
        status: postLockExisting.responseStatus,
        body: postLockExisting.responseBodyJson,
        replayed: true,
      };
    }

    const row = lockedRes.rows[0] as {
      id: string;
      status: string;
      attempts: number;
      max_attempts: number;
      retry_count: number;
      total_attempts: number;
      last_error_code: string | null;
    };

    // Passo 5: Validações de domínio
    if (row.status !== "failed") {
      throw new AuthDomainError(
        409,
        "STATE_CONFLICT",
        "Somente eventos em estado failed podem ser reprocessados manualmente.",
      );
    }

    if (Number(row.retry_count) >= 20) {
      throw new AuthDomainError(
        409,
        "STATE_CONFLICT",
        "Limite máximo de reprocessamentos manuais atingido para este evento.",
      );
    }

    const secretCheck = await tx
      .select({ id: outboxDeliverySecrets.id })
      .from(outboxDeliverySecrets)
      .where(
        and(
          eq(outboxDeliverySecrets.tenantId, input.tenantId),
          eq(outboxDeliverySecrets.outboxEventId, input.outboxEventId),
        ),
      )
      .limit(1);

    if (secretCheck.length > 0) {
      throw new AuthDomainError(
        409,
        "STATE_CONFLICT",
        "Eventos com segredo efêmero de entrega não podem ser rearmados; emita um novo desafio ou convite.",
      );
    }

    const nextRetryCount = Number(row.retry_count) + 1;
    const responseBody: Record<string, unknown> = {
      id: row.id,
      status: "pending",
      attempts: 0,
      max_attempts: Number(row.max_attempts),
      retry_count: nextRetryCount,
      total_attempts: Number(row.total_attempts),
    };

    // Passo 6: Barreira atômica de unicidade ANTES de mutar evento/auditoria
    const insertedKey = await tx.execute(sql`
      INSERT INTO public.idempotency_keys (
        tenant_id, route, idempotency_key, request_hash, response_status, response_body_json
      )
      VALUES (
        ${input.tenantId}, ${OUTBOX_RETRY_ROUTE}, ${key}, ${requestHash}, 200, ${JSON.stringify(responseBody)}::jsonb
      )
      ON CONFLICT (tenant_id, route, idempotency_key) DO NOTHING
      RETURNING id
    `);

    // Passo 8: Se 0 linhas -> corrida vencida por outra transação; relê vencedor sem mutar nada
    if (insertedKey.rows.length === 0) {
      const winner = await findKey();
      if (!winner) {
        throw new AuthDomainError(500, "INTERNAL_ERROR", "Falha ao resolver conflito de idempotência.");
      }
      if (winner.requestHash !== requestHash) {
        throw new AuthDomainError(
          409,
          "IDEMPOTENCY_CONFLICT",
          "Idempotency-Key já utilizada para outra requisição.",
        );
      }
      return {
        status: winner.responseStatus,
        body: winner.responseBodyJson,
        replayed: true,
      };
    }

    // Hook exclusivo para teste de rollback integral
    input._testHookAfterIdempotencyInsert?.();

    // Passo 7: Mutação do evento + auditoria na mesma transação
    await tx.execute(sql`
      UPDATE public.outbox_events
      SET status = 'pending',
          attempts = 0,
          retry_count = retry_count + 1,
          available_at = now(),
          claim_token = NULL,
          lease_expires_at = NULL,
          locked_by = NULL,
          last_error_code = NULL
      WHERE tenant_id = ${input.tenantId} AND id = ${input.outboxEventId}
    `);

    await appendAuditEvent(tx, {
      tenantId: input.tenantId,
      eventType: "outbox.retry_requested",
      actorType: "user",
      actorId: input.actorUserId,
      metadata: {
        outbox_event_id: input.outboxEventId,
        previous_attempts: Number(row.attempts),
        previous_total_attempts: Number(row.total_attempts),
        previous_last_error_code: row.last_error_code,
        retry_count: nextRetryCount,
      },
    });

    return {
      status: 200,
      body: responseBody,
      replayed: false,
    };
  });
}
