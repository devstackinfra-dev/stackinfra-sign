import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decryptDeliverySecret, encryptDeliverySecret } from "@/infrastructure/crypto";
import {
  auditEvents,
  createDatabasePool,
  createDrizzleClient,
  type Database,
  idempotencyKeys,
  outboxDeliverySecrets,
  outboxEvents,
  tenants,
  users,
  withTenantTransaction,
} from "@/infrastructure/database";
import { runMigrations } from "@/infrastructure/database/migrate";
import {
  enqueueOutboxEvent,
  type OutboxEventHandler,
  processOutboxBatch,
  retryOutboxEvent,
} from "@/infrastructure/outbox";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const testMigrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;
const testOutboxUrl = process.env.TEST_DATABASE_OUTBOX_URL;

describe.skipIf(!testDatabaseUrl || !testMigrationUrl || !testOutboxUrl)(
  "Etapa 4A-3 — Outbox Worker, AES-256-GCM, Fencing e Concorrência de Idempotência (PostgreSQL real)",
  () => {
    let appPool: Pool;
    let adminPool: Pool;
    let outboxPool: Pool;
    let appDb: Database;
    let outboxDb: Database;

    const runId = crypto.randomUUID().slice(0, 8);
    const tenantId = crypto.randomUUID();
    const userId = crypto.randomUUID();

    beforeAll(async () => {
      await runMigrations(testMigrationUrl!);
      appPool = createDatabasePool(testDatabaseUrl!);
      adminPool = createDatabasePool(testMigrationUrl!);
      outboxPool = createDatabasePool(testOutboxUrl!);
      appDb = createDrizzleClient(appPool);
      outboxDb = createDrizzleClient(outboxPool);

      await appDb.insert(users).values({
        id: userId,
        emailNormalized: `stage4a3-${runId}@stacksign.test`,
        name: "Stage 4A3 Owner",
        status: "active",
      });
      await withTenantTransaction(appDb, tenantId, async (tx) => {
        await tx.insert(tenants).values({
          id: tenantId,
          name: `Tenant 4A3 ${runId}`,
          slug: `t4a3-${runId}`,
        });
      });
    });

    afterAll(async () => {
      if (appPool) await appPool.end();
      if (adminPool) await adminPool.end();
      if (outboxPool) await outboxPool.end();
    });

    it("cifra e decifra segredo temporário com AES-256-GCM e zeroiza tombstone após entrega confirmada", async () => {
      const enc = encryptDeliverySecret("OTP-998877", { aad: "ctx-1" });
      expect(enc.ciphertext).not.toContain("OTP-998877");
      expect(decryptDeliverySecret(enc, { aad: "ctx-1" })).toBe("OTP-998877");
      expect(() => decryptDeliverySecret(enc, { aad: "ctx-wrong" })).toThrow();

      // Limpa eventos pendentes de outros testes para determinismo
      await adminPool.query(
        "UPDATE public.outbox_events SET status = 'failed', claim_token = NULL, lease_expires_at = NULL WHERE status IN ('pending', 'processing')",
      );

      const aggId = crypto.randomUUID();
      const { outboxEventId } = await withTenantTransaction(appDb, tenantId, async (tx) =>
        enqueueOutboxEvent(tx, {
          tenantId,
          aggregateType: "signer",
          aggregateId: aggId,
          eventType: "test.secret_delivery",
          payload: { channel: "email" },
          ephemeralSecret: {
            plaintext: "SUPER-SECRET-TOKEN",
            deliveryIdempotencyKey: `deliv-${runId}-1`,
            expiresAt: new Date(Date.now() + 15 * 60_000),
          },
        }),
      );

      let receivedSecret: string | null = null;
      const handlers = new Map<string, OutboxEventHandler>([
        [
          "test.secret_delivery",
          async (ctx) => {
            receivedSecret = ctx.decryptedSecret;
            expect(await ctx.renewLease(90)).toBe(true);
          },
        ],
      ]);

      const result = await processOutboxBatch(outboxDb, appDb, handlers, { limit: 10 });
      expect(result.claimed).toBeGreaterThanOrEqual(1);
      expect(result.processed).toBeGreaterThanOrEqual(1);
      expect(receivedSecret).toBe("SUPER-SECRET-TOKEN");

      // Tombstone zeroizado após entrega
      const secretRow = await withTenantTransaction(appDb, tenantId, async (tx) => {
        const rows = await tx
          .select()
          .from(outboxDeliverySecrets)
          .where(eq(outboxDeliverySecrets.outboxEventId, outboxEventId));
        return rows[0];
      });
      expect(secretRow?.deliveryStatus).toBe("sent");
      expect(secretRow?.ciphertext).toBeNull();
      expect(secretRow?.iv).toBeNull();
      expect(secretRow?.authTag).toBeNull();
      expect(secretRow?.consumedAt).not.toBeNull();
    });

    it("valida os 4 cenários concorrentes obrigatórios de retry manual (P1), limite retry_count=20 e bloqueio com tombstone", async () => {
      const createFailedEvent = async (retryCount = 0) => {
        const id = crypto.randomUUID();
        await adminPool.query(
          `INSERT INTO public.outbox_events (id, tenant_id, aggregate_type, aggregate_id, event_type, status, attempts, max_attempts, retry_count, total_attempts, last_error_code)
           VALUES ($1, $2, 'envelope', $3, 'envelope.finalize_requested', 'failed', 5, 5, $4, 5, 'MAX_ATTEMPTS_EXCEEDED')`,
          [id, tenantId, crypto.randomUUID(), retryCount],
        );
        return id;
      };

      // Cenário 1: Mesma Idempotency-Key + mesmo evento simultaneamente (Promise.all)
      const e1 = await createFailedEvent(0);
      const sameKey = `retry-same-${runId}`;
      const [r1a, r1b] = await Promise.all([
        retryOutboxEvent(appDb, { tenantId, outboxEventId: e1, actorUserId: userId, idempotencyKey: sameKey }),
        retryOutboxEvent(appDb, { tenantId, outboxEventId: e1, actorUserId: userId, idempotencyKey: sameKey }),
      ]);
      expect(r1a.status).toBe(200);
      expect(r1b.status).toBe(200);
      expect(r1a.body).toEqual(r1b.body);

      const e1Row = await withTenantTransaction(appDb, tenantId, async (tx) => {
        const [ev] = await tx.select().from(outboxEvents).where(eq(outboxEvents.id, e1));
        const audits = await tx
          .select()
          .from(auditEvents)
          .where(and(eq(auditEvents.tenantId, tenantId), eq(auditEvents.eventType, "outbox.retry_requested")));
        const keys = await tx
          .select()
          .from(idempotencyKeys)
          .where(and(eq(idempotencyKeys.tenantId, tenantId), eq(idempotencyKeys.idempotencyKey, sameKey)));
        return { ev, auditsForE1: audits.filter((a) => a.metadataJson.outbox_event_id === e1), keys };
      });
      expect(e1Row.ev?.status).toBe("pending");
      expect(e1Row.ev?.attempts).toBe(0);
      expect(e1Row.ev?.retryCount).toBe(1);
      expect(e1Row.ev?.totalAttempts).toBe(5);
      expect(e1Row.auditsForE1).toHaveLength(1);
      expect(e1Row.keys).toHaveLength(1);

      // Cenário 2: Mesma Idempotency-Key + eventos DIFERENTES simultaneamente
      const e2a = await createFailedEvent(0);
      const e2b = await createFailedEvent(0);
      const conflictKey = `retry-diff-event-${runId}`;
      const settled2 = await Promise.allSettled([
        retryOutboxEvent(appDb, { tenantId, outboxEventId: e2a, actorUserId: userId, idempotencyKey: conflictKey }),
        retryOutboxEvent(appDb, { tenantId, outboxEventId: e2b, actorUserId: userId, idempotencyKey: conflictKey }),
      ]);
      const fulfilled2 = settled2.filter((s) => s.status === "fulfilled");
      const rejected2 = settled2.filter((s) => s.status === "rejected");
      expect(fulfilled2).toHaveLength(1);
      expect(rejected2).toHaveLength(1);
      expect((rejected2[0] as PromiseRejectedResult).reason.code).toBe("IDEMPOTENCY_CONFLICT");

      // Cenário 3: Chaves DIFERENTES + mesmo evento simultaneamente
      const e3 = await createFailedEvent(0);
      const settled3 = await Promise.allSettled([
        retryOutboxEvent(appDb, { tenantId, outboxEventId: e3, actorUserId: userId, idempotencyKey: `k3a-${runId}` }),
        retryOutboxEvent(appDb, { tenantId, outboxEventId: e3, actorUserId: userId, idempotencyKey: `k3b-${runId}` }),
      ]);
      expect(settled3.filter((s) => s.status === "fulfilled")).toHaveLength(1);
      const rej3 = settled3.find((s) => s.status === "rejected") as PromiseRejectedResult;
      expect(rej3.reason.code).toBe("STATE_CONFLICT");

      // Cenário 4: Falha induzida após INSERT idempotency_keys -> ROLLBACK integral
      const e4 = await createFailedEvent(0);
      const failKey = `retry-rollback-${runId}`;
      await expect(
        retryOutboxEvent(appDb, {
          tenantId,
          outboxEventId: e4,
          actorUserId: userId,
          idempotencyKey: failKey,
          _testHookAfterIdempotencyInsert: () => {
            throw new Error("Simulated failure after idempotency insert");
          },
        }),
      ).rejects.toThrow("Simulated failure");

      // Nenhum registro órfão e nova tentativa com a mesma chave funciona!
      const afterRollback = await retryOutboxEvent(appDb, {
        tenantId,
        outboxEventId: e4,
        actorUserId: userId,
        idempotencyKey: failKey,
      });
      expect(afterRollback.status).toBe(200);
      expect(afterRollback.replayed).toBe(false);

      // Limite retry_count = 20 (replay permitido, nova chave rejeitada com 409 STATE_CONFLICT)
      const eLimit = await createFailedEvent(19);
      const key20 = `retry-limit-20-${runId}`;
      const ok20 = await retryOutboxEvent(appDb, {
        tenantId,
        outboxEventId: eLimit,
        actorUserId: userId,
        idempotencyKey: key20,
      });
      expect(ok20.body.retry_count).toBe(20);

      // Simula nova falha mantendo retry_count = 20
      await adminPool.query("UPDATE public.outbox_events SET status = 'failed', attempts = 5 WHERE id = $1", [eLimit]);

      // Replay da mesma chave key20 ainda funciona!
      const replay20 = await retryOutboxEvent(appDb, {
        tenantId,
        outboxEventId: eLimit,
        actorUserId: userId,
        idempotencyKey: key20,
      });
      expect(replay20.replayed).toBe(true);
      expect(replay20.status).toBe(200);

      // Nova chave quando retry_count = 20 -> 409 STATE_CONFLICT
      await expect(
        retryOutboxEvent(appDb, {
          tenantId,
          outboxEventId: eLimit,
          actorUserId: userId,
          idempotencyKey: `retry-limit-21-${runId}`,
        }),
      ).rejects.toMatchObject({ status: 409, code: "STATE_CONFLICT" });

      // Bloqueio de retry quando existe tombstone zeroizado em outbox_delivery_secrets
      const eWithTombstone = await createFailedEvent(0);
      await adminPool.query(
        `INSERT INTO public.outbox_delivery_secrets (tenant_id, outbox_event_id, delivery_idempotency_key, delivery_status, ciphertext, iv, auth_tag, expires_at)
         VALUES ($1, $2, $3, 'failed', NULL, NULL, NULL, now() + interval '1 hour')`,
        [tenantId, eWithTombstone, `tomb-${runId}`],
      );
      await expect(
        retryOutboxEvent(appDb, {
          tenantId,
          outboxEventId: eWithTombstone,
          actorUserId: userId,
          idempotencyKey: `retry-tomb-${runId}`,
        }),
      ).rejects.toMatchObject({ status: 409, code: "STATE_CONFLICT" });
    });
  },
);
