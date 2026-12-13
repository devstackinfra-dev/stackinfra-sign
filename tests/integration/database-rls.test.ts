import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  apiKeys,
  auditEvents,
  createDatabasePool,
  createDrizzleClient,
  type Database,
  sessions,
  tenantMembers,
  tenants,
  users,
  withTenantTransaction,
} from "@/infrastructure/database";
import { runMigrations } from "@/infrastructure/database/migrate";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const testMigrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

describe.skipIf(!testDatabaseUrl || !testMigrationUrl)(
  "PostgreSQL 16 + Drizzle + Multi-Tenancy RLS (integração real)",
  () => {
    let appPool: Pool;
    let appDb: Database;

    const runId = crypto.randomUUID().slice(0, 8);
    const tenantAId = crypto.randomUUID();
    const tenantBId = crypto.randomUUID();
    const userAId = crypto.randomUUID();
    const userBId = crypto.randomUUID();

    beforeAll(async () => {
      // 1. Executa migrações com role administrativa e valida idempotência na 2ª execução
      await runMigrations(testMigrationUrl!);
      await runMigrations(testMigrationUrl!);

      // 2. Pool da aplicação com max: 1 para forçar reutilização da mesma conexão física
      appPool = createDatabasePool(testDatabaseUrl!);
      // Sobrescreve max para testar explicitamente vazamento de contexto na mesma conexão
      (appPool as unknown as { options: { max: number } }).options.max = 1;
      appDb = createDrizzleClient(appPool);
    });

    afterAll(async () => {
      if (appPool) {
        await appPool.end();
      }
    });

    it("conecta usando role sem SUPERUSER e sem BYPASSRLS", async () => {
      const res = await appPool.query<{
        current_user: string;
        rolsuper: boolean;
        rolbypassrls: boolean;
      }>(
        `SELECT current_user, r.rolsuper, r.rolbypassrls
         FROM pg_roles r
         WHERE r.rolname = current_user`,
      );

      expect(res.rows[0]).toBeDefined();
      expect(res.rows[0]?.rolsuper).toBe(false);
      expect(res.rows[0]?.rolbypassrls).toBe(false);
    });

    it("cria entidades globais e isoladas por tenant e respeita constraints", async () => {
      await appDb.insert(users).values([
        {
          id: userAId,
          emailNormalized: `usera-${runId}@stacksign.test`,
          name: "Usuário A",
          status: "active",
        },
        {
          id: userBId,
          emailNormalized: `userb-${runId}@stacksign.test`,
          name: "Usuário B",
          status: "active",
        },
      ]);

      // Email único global
      await expect(
        appDb.insert(users).values({
          emailNormalized: `usera-${runId}@stacksign.test`,
          name: "Duplicado",
        }),
      ).rejects.toThrow();

      // Cria Tenant A dentro do próprio contexto transacional
      await withTenantTransaction(appDb, tenantAId, async (tx) => {
        await tx.insert(tenants).values({
          id: tenantAId,
          name: "Tenant A",
          slug: `tenant-a-${runId}`,
        });
        await tx.insert(tenantMembers).values({
          tenantId: tenantAId,
          userId: userAId,
          role: "owner",
        });
        await tx.insert(sessions).values({
          tenantId: tenantAId,
          userId: userAId,
          tokenHash: `sess-a-${runId}`,
          expiresAt: new Date(Date.now() + 3_600_000),
        });
        await tx.insert(apiKeys).values({
          tenantId: tenantAId,
          name: "Chave A",
          keyPrefix: "stk_a",
          secretHash: `key-a-${runId}`,
          scopes: ["envelopes:read"],
        });
        await tx.insert(auditEvents).values({
          tenantId: tenantAId,
          eventType: "tenant.created",
          actorType: "system",
          actorId: userAId,
          metadataJson: { source: "integration-test" },
          previousEventHash: null,
          eventHash: `hash-a-${runId}`,
        });
      });

      // Cria Tenant B em outra transação isolada
      await withTenantTransaction(appDb, tenantBId, async (tx) => {
        await tx.insert(tenants).values({
          id: tenantBId,
          name: "Tenant B",
          slug: `tenant-b-${runId}`,
        });
        await tx.insert(tenantMembers).values({
          tenantId: tenantBId,
          userId: userBId,
          role: "admin",
        });
        await tx.insert(apiKeys).values({
          tenantId: tenantBId,
          name: "Chave B",
          keyPrefix: "stk_b",
          secretHash: `key-b-${runId}`,
          scopes: ["envelopes:write"],
        });
      });

      // Constraint única (tenant_id, user_id) em tenant_members
      await expect(
        withTenantTransaction(appDb, tenantAId, async (tx) => {
          await tx.insert(tenantMembers).values({
            tenantId: tenantAId,
            userId: userAId,
            role: "admin",
          });
        }),
      ).rejects.toThrow();
    });

    it("bloqueia leitura e escrita sem contexto de tenant (fail-closed)", async () => {
      const visibleTenants = await appDb.select().from(tenants);
      const visibleMembers = await appDb.select().from(tenantMembers);
      const visibleKeys = await appDb.select().from(apiKeys);
      const visibleAudit = await appDb.select().from(auditEvents);

      expect(visibleTenants).toHaveLength(0);
      expect(visibleMembers).toHaveLength(0);
      expect(visibleKeys).toHaveLength(0);
      expect(visibleAudit).toHaveLength(0);

      await expect(
        appDb.insert(apiKeys).values({
          tenantId: tenantAId,
          name: "Sem Contexto",
          keyPrefix: "stk_x",
          secretHash: `key-x-${runId}`,
        }),
      ).rejects.toThrow();
    });

    it("impede leitura, alteração e inserção cruzada entre Tenant A e Tenant B via RLS", async () => {
      await withTenantTransaction(appDb, tenantAId, async (tx) => {
        const visibleTenants = await tx.select().from(tenants);
        const visibleKeys = await tx.select().from(apiKeys);
        const visibleMembers = await tx.select().from(tenantMembers);

        expect(visibleTenants.map((t) => t.id)).toEqual([tenantAId]);
        expect(visibleKeys.map((k) => k.tenantId)).toEqual([tenantAId]);
        expect(visibleMembers.map((m) => m.tenantId)).toEqual([tenantAId]);

        // Tentativa de alterar registro do Tenant B estando no contexto do Tenant A
        const updatedB = await tx
          .update(apiKeys)
          .set({ name: "Hackeado" })
          .where(eq(apiKeys.tenantId, tenantBId))
          .returning();
        expect(updatedB).toHaveLength(0);

        // Tentativa de inserir registro com tenantId = Tenant B estando no contexto do Tenant A
        await expect(
          tx.insert(apiKeys).values({
            tenantId: tenantBId,
            name: "Cross Tenant Insert",
            keyPrefix: "stk_cross",
            secretHash: `key-cross-${runId}`,
          }),
        ).rejects.toThrow();
      });
    });

    it("impede UPDATE e DELETE em audit_events para a role da aplicação", async () => {
      await withTenantTransaction(appDb, tenantAId, async (tx) => {
        const events = await tx.select().from(auditEvents);
        expect(events.length).toBeGreaterThanOrEqual(1);

        await expect(
          tx
            .update(auditEvents)
            .set({ eventType: "tampered" })
            .where(eq(auditEvents.tenantId, tenantAId)),
        ).rejects.toThrow();

        await expect(
          tx.delete(auditEvents).where(eq(auditEvents.tenantId, tenantAId)),
        ).rejects.toThrow();
      });
    });

    it("não vaza contexto de tenant entre transações consecutivas no mesmo pool", async () => {
      // Transação 1 define Tenant A
      const countA = await withTenantTransaction(appDb, tenantAId, async (tx) => {
        const rows = await tx.select().from(tenants);
        return rows.length;
      });
      expect(countA).toBe(1);

      // Query fora de transação na mesma conexão reutilizada deve voltar vazia (setting limpo)
      const afterCommit = await appDb.select().from(tenants);
      expect(afterCommit).toHaveLength(0);

      // Transação 2 que falha (ROLLBACK) no Tenant B não pode vazar contexto para a próxima
      await expect(
        withTenantTransaction(appDb, tenantBId, async (tx) => {
          const rows = await tx.select().from(tenants);
          expect(rows.map((r) => r.id)).toEqual([tenantBId]);
          throw new Error("Erro simulado para forçar rollback");
        }),
      ).rejects.toThrow("Erro simulado para forçar rollback");

      const afterRollback = await appDb.select().from(tenants);
      expect(afterRollback).toHaveLength(0);
    });
  },
);
