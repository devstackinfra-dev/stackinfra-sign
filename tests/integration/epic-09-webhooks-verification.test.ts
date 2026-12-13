import crypto from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDatabasePool,
  createDrizzleClient,
  type Database,
  envelopes,
  tenants,
  users,
  withTenantTransaction,
} from "@/infrastructure/database";
import { runMigrations } from "@/infrastructure/database/migrate";
import { createVerificationRecordInTx, lookupPublicVerification } from "@/modules/verification";
import {
  computeWebhookHmacSignature,
  createWebhookEndpoint,
  isBlockedIpAddress,
  listWebhooks,
  revokeWebhookEndpoint,
  validateAndResolveWebhookUrl,
} from "@/modules/webhooks";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const testMigrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

describe("Epic 09 — Anti-SSRF (IPv4/IPv6/Mapped/DNS Rebinding), HMAC e Verificação Pública", () => {
  it("bloqueia todos os vetores anti-SSRF (loopback, RFC1918, metadata, IPv6 ULA/loopback, IPv4-mapeado em IPv6 e HTTP)", async () => {
    const blockedIps = [
      "127.0.0.1",
      "127.255.255.254",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.10",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:10.0.0.5",
      "::ffff:7f00:0001",
      "::ffff:a9fe:a9fe",
    ];
    for (const ip of blockedIps) {
      expect(isBlockedIpAddress(ip), `Expected ${ip} to be blocked`).toBe(true);
    }

    expect(isBlockedIpAddress("93.184.216.34")).toBe(false);
    expect(isBlockedIpAddress("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);

    // HTTP bloqueado
    await expect(validateAndResolveWebhookUrl("http://example.com/hook")).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });

    // DNS apontando para IP privado ou IPv4-mapeado em IPv6 bloqueado
    await expect(
      validateAndResolveWebhookUrl("https://rebind.attacker.example/hook", async () => [
        { address: "::ffff:169.254.169.254", family: 6 },
      ]),
    ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });

    // DNS público válido é aceito e fixado (pinnedIp)
    const ok = await validateAndResolveWebhookUrl("https://hooks.example.com/stacksign", async () => [
      { address: "93.184.216.34", family: 4 },
    ]);
    expect(ok.pinnedIp).toBe("93.184.216.34");
    expect(ok.pinnedFamily).toBe(4);

    // Assinatura HMAC determinística
    const sig = computeWebhookHmacSignature("whsec_test", "1700000000", '{"ok":true}');
    expect(sig).toMatch(/^v1=[a-f0-9]{64}$/);
  });

  describe.skipIf(!testDatabaseUrl || !testMigrationUrl)("PostgreSQL real — Webhooks + Verificação Pública", () => {
    let appPool: Pool;
    let appDb: Database;
    const runId = crypto.randomUUID().slice(0, 8);
    const tenantId = crypto.randomUUID();
    const userId = crypto.randomUUID();
    const envId = crypto.randomUUID();

    beforeAll(async () => {
      await runMigrations(testMigrationUrl!);
      appPool = createDatabasePool(testDatabaseUrl!);
      appDb = createDrizzleClient(appPool);

      await appDb.insert(users).values({
        id: userId,
        emailNormalized: `ep9-${runId}@stacksign.test`,
        name: "Owner Ep9",
      });
      await withTenantTransaction(appDb, tenantId, async (tx) => {
        await tx.insert(tenants).values({ id: tenantId, name: `T9 ${runId}`, slug: `t9-${runId}` });
        await tx.insert(envelopes).values({ id: envId, tenantId, title: "Envelope Verificado" });
      });
    });

    afterAll(async () => {
      if (appPool) await appPool.end();
    });

    it("cadastra webhook com segredo cifrado, não vaza segredo na listagem e valida verificação pública sem PII", async () => {
      const created = await createWebhookEndpoint(appDb, {
        tenantId,
        actorUserId: userId,
        url: "https://hooks.example.com/events",
        events: ["envelope.completed", "signer.signed"],
        dnsResolver: async () => [{ address: "93.184.216.34", family: 4 }],
      });
      expect(created.signing_secret).toMatch(/^whsec_/);

      const list = await listWebhooks(appDb, tenantId);
      expect(list).toHaveLength(1);
      expect(JSON.stringify(list)).not.toContain(created.signing_secret);

      const revoked = await revokeWebhookEndpoint(appDb, {
        tenantId,
        webhookId: created.id,
        actorUserId: userId,
      });
      expect(revoked.status).toBe("revoked");

      // Verificação pública limitada (zero PII)
      const { code } = await withTenantTransaction(appDb, tenantId, async (tx) =>
        createVerificationRecordInTx(tx, {
          tenantId,
          envelopeId: envId,
          envelopeStatus: "completed",
          finalPdfSha256: "a".repeat(64),
          completedAt: new Date(),
        }),
      );

      const pub = await lookupPublicVerification(appDb, code);
      expect(pub.valid).toBe(true);
      expect(pub.final_pdf_sha256).toBe("a".repeat(64));
      expect(Object.keys(pub).sort()).toEqual([
        "code",
        "completed_at",
        "envelope_status",
        "final_pdf_sha256",
        "valid",
      ]);

      await expect(lookupPublicVerification(appDb, "STK-0000-0000-0000")).rejects.toMatchObject({
        status: 404,
        code: "RESOURCE_NOT_FOUND",
      });
    });
  });
});
