import crypto from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  decryptDeliverySecret,
  encryptDeliverySecret,
  generateOpaqueToken,
} from "@/infrastructure/crypto";
import {
  type Database,
  webhookDeliveries,
  webhooks,
  withTenantTransaction,
} from "@/infrastructure/database";
import { registerOutboxHandler } from "@/infrastructure/outbox";
import { appendAuditEvent } from "@/modules/audit";
import { AuthDomainError } from "@/modules/auth";
import {
  type DnsResolverFn,
  sendSsrfSafeWebhookPost,
  validateAndResolveWebhookUrl,
} from "./ssrf-guard";

export const WEBHOOK_EVENT_TYPES = [
  "envelope.created",
  "envelope.sent",
  "envelope.viewed",
  "signer.authenticated",
  "signer.signed",
  "signer.rejected",
  "envelope.partially_signed",
  "envelope.completed",
  "envelope.cancelled",
  "envelope.expired",
] as const;

export const createWebhookSchema = z.object({
  url: z.string().url(),
  events: z.array(z.enum(WEBHOOK_EVENT_TYPES)).min(1),
});

export function computeWebhookHmacSignature(secret: string, timestamp: string, rawBody: string): string {
  const sig = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`, "utf8")
    .digest("hex");
  return `v1=${sig}`;
}

export async function createWebhookEndpoint(
  db: Database,
  input: {
    tenantId: string;
    actorUserId: string;
    url: string;
    events: string[];
    dnsResolver?: DnsResolverFn;
  },
) {
  await validateAndResolveWebhookUrl(input.url, input.dnsResolver);

  const rawSecret = `whsec_${generateOpaqueToken(32)}`;
  const encrypted = encryptDeliverySecret(rawSecret, { aad: `webhook:${input.tenantId}` });

  return withTenantTransaction(db, input.tenantId, async (tx) => {
    const [created] = await tx
      .insert(webhooks)
      .values({
        tenantId: input.tenantId,
        url: input.url,
        events: input.events,
        status: "active",
        secretKeyVersion: encrypted.keyVersion,
        secretCiphertext: encrypted.ciphertext,
        secretIv: encrypted.iv,
        secretAuthTag: encrypted.authTag,
      })
      .returning();

    await appendAuditEvent(tx, {
      tenantId: input.tenantId,
      eventType: "webhook.created",
      actorType: "user",
      actorId: input.actorUserId,
      metadata: { webhook_id: created!.id, url: created!.url, events: created!.events },
    });

    return {
      id: created!.id,
      url: created!.url,
      events: created!.events,
      status: created!.status,
      signing_secret: rawSecret, // exibido apenas 1x
      created_at: created!.createdAt.toISOString(),
    };
  });
}

export async function listWebhooks(db: Database, tenantId: string) {
  return withTenantTransaction(db, tenantId, async (tx) => {
    const rows = await tx
      .select()
      .from(webhooks)
      .where(eq(webhooks.tenantId, tenantId))
      .orderBy(desc(webhooks.createdAt));

    return rows.map((w) => ({
      id: w.id,
      url: w.url,
      events: w.events,
      status: w.status,
      created_at: w.createdAt.toISOString(),
    }));
  });
}

export async function revokeWebhookEndpoint(
  db: Database,
  input: { tenantId: string; webhookId: string; actorUserId: string },
) {
  return withTenantTransaction(db, input.tenantId, async (tx) => {
    const updated = await tx
      .update(webhooks)
      .set({ status: "revoked", updatedAt: new Date() })
      .where(and(eq(webhooks.tenantId, input.tenantId), eq(webhooks.id, input.webhookId)))
      .returning({ id: webhooks.id, status: webhooks.status });

    if (updated.length === 0) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Webhook não encontrado.");
    }

    await appendAuditEvent(tx, {
      tenantId: input.tenantId,
      eventType: "webhook.revoked",
      actorType: "user",
      actorId: input.actorUserId,
      metadata: { webhook_id: input.webhookId },
    });

    return updated[0]!;
  });
}

let webhookHandlerRegistered = false;

export function registerWebhookOutboxHandler(
  customSender?: typeof sendSsrfSafeWebhookPost,
): void {
  if (webhookHandlerRegistered && !customSender) return;
  webhookHandlerRegistered = true;

  const sender = customSender ?? sendSsrfSafeWebhookPost;

  registerOutboxHandler("webhook.dispatch", async (ctx) => {
    const webhookEvent = String(ctx.event.payloadJson.webhook_event ?? "");
    if (!webhookEvent) return;

    const activeHooks = await ctx.tx
      .select()
      .from(webhooks)
      .where(and(eq(webhooks.tenantId, ctx.event.tenantId), eq(webhooks.status, "active")));

    const matching = activeHooks.filter((w) => w.events.includes(webhookEvent));
    if (matching.length === 0) return;

    const timestamp = String(Math.floor(Date.now() / 1000));
    const rawBody = JSON.stringify({
      event_id: ctx.event.id,
      event_type: webhookEvent,
      occurred_at: new Date().toISOString(),
      data: ctx.event.payloadJson,
    });

    const alreadyDelivered = await ctx.tx
      .select({ webhookId: webhookDeliveries.webhookId })
      .from(webhookDeliveries)
      .where(
        and(
          eq(webhookDeliveries.tenantId, ctx.event.tenantId),
          eq(webhookDeliveries.eventId, ctx.event.id),
          eq(webhookDeliveries.status, "delivered"),
        ),
      );
    const deliveredSet = new Set(alreadyDelivered.map((d) => d.webhookId));

    let failedCount = 0;
    let lastErrorMessage = "WEBHOOK_DELIVERY_FAILED";

    for (const hook of matching) {
      if (deliveredSet.has(hook.id)) continue;

      const secret = decryptDeliverySecret(
        {
          keyVersion: hook.secretKeyVersion,
          ciphertext: hook.secretCiphertext,
          iv: hook.secretIv,
          authTag: hook.secretAuthTag,
        },
        { aad: `webhook:${ctx.event.tenantId}` },
      );

      const signature = computeWebhookHmacSignature(secret, timestamp, rawBody);
      try {
        const res = await sender(
          hook.url,
          {
            "X-StackSign-Event-Id": ctx.event.id,
            "X-StackSign-Timestamp": timestamp,
            "X-StackSign-Signature": signature,
          },
          rawBody,
        );

        const ok = res.statusCode >= 200 && res.statusCode < 300;
        await withTenantTransaction(ctx.db, ctx.event.tenantId, async (logTx) => {
          await logTx.insert(webhookDeliveries).values({
            tenantId: ctx.event.tenantId,
            webhookId: hook.id,
            eventId: ctx.event.id,
            eventType: webhookEvent,
            status: ok ? "delivered" : "failed",
            httpStatus: res.statusCode,
            attempts: ctx.event.attempts,
            lastError: ok ? null : `HTTP_${res.statusCode}`,
            deliveredAt: ok ? new Date() : null,
          });
        });

        if (!ok) {
          failedCount++;
          lastErrorMessage = `HTTP_${res.statusCode}`;
        }
      } catch (err) {
        const msg = (err instanceof Error ? err.message : "DELIVERY_ERROR").slice(0, 200);
        await withTenantTransaction(ctx.db, ctx.event.tenantId, async (logTx) => {
          await logTx.insert(webhookDeliveries).values({
            tenantId: ctx.event.tenantId,
            webhookId: hook.id,
            eventId: ctx.event.id,
            eventType: webhookEvent,
            status: "failed",
            attempts: ctx.event.attempts,
            lastError: msg,
          });
        });
        failedCount++;
        lastErrorMessage = msg;
      }
    }

    if (failedCount > 0) {
      throw Object.assign(new Error(`Webhook delivery failed (${failedCount}): ${lastErrorMessage}`), {
        errorCode: "WEBHOOK_DELIVERY_FAILED",
      });
    }
  });
}
