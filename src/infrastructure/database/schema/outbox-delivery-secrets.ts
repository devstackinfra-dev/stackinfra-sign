import { integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { tenants } from "./tenants";

export const OUTBOX_DELIVERY_STATUSES = ["pending", "sending", "sent", "failed"] as const;
export type OutboxDeliveryStatus = (typeof OUTBOX_DELIVERY_STATUSES)[number];

export const outboxDeliverySecrets = pgTable(
  "outbox_delivery_secrets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    outboxEventId: uuid("outbox_event_id").notNull(),
    deliveryIdempotencyKey: text("delivery_idempotency_key").notNull(),
    deliveryStatus: text("delivery_status").$type<OutboxDeliveryStatus>().notNull().default("pending"),
    keyVersion: integer("key_version").notNull().default(1),
    ciphertext: text("ciphertext"),
    iv: text("iv"),
    authTag: text("auth_tag"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("outbox_delivery_secrets_tenant_idempotency_unique").on(
      table.tenantId,
      table.deliveryIdempotencyKey,
    ),
    unique("outbox_delivery_secrets_tenant_event_unique").on(
      table.tenantId,
      table.outboxEventId,
    ),
  ],
);

export type OutboxDeliverySecretRow = typeof outboxDeliverySecrets.$inferSelect;
export type NewOutboxDeliverySecretRow = typeof outboxDeliverySecrets.$inferInsert;
