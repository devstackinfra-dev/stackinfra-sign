import { index, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { tenants } from "./tenants";

export const WEBHOOK_STATUSES = ["active", "paused", "revoked"] as const;
export type WebhookStatus = (typeof WEBHOOK_STATUSES)[number];

export const WEBHOOK_DELIVERY_STATUSES = ["pending", "delivered", "failed"] as const;
export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];

export const webhooks = pgTable(
  "webhooks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    url: text("url").notNull(),
    events: text("events").array().notNull().default([]),
    status: text("status").$type<WebhookStatus>().notNull().default("active"),
    secretKeyVersion: integer("secret_key_version").notNull().default(1),
    secretCiphertext: text("secret_ciphertext").notNull(),
    secretIv: text("secret_iv").notNull(),
    secretAuthTag: text("secret_auth_tag").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("webhooks_tenant_id_id_unique").on(table.tenantId, table.id),
    index("webhooks_tenant_status_idx").on(table.tenantId, table.status),
  ],
);

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    webhookId: uuid("webhook_id").notNull(),
    eventId: uuid("event_id").notNull(),
    eventType: text("event_type").notNull(),
    status: text("status").$type<WebhookDeliveryStatus>().notNull().default("pending"),
    httpStatus: integer("http_status"),
    attempts: integer("attempts").notNull().default(1),
    lastError: text("last_error"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("webhook_deliveries_tenant_webhook_created_idx").on(
      table.tenantId,
      table.webhookId,
      table.createdAt,
    ),
  ],
);

export const verificationRecords = pgTable(
  "verification_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    envelopeId: uuid("envelope_id").notNull(),
    code: text("code").notNull().unique(),
    envelopeStatus: text("envelope_status").notNull(),
    finalPdfSha256: text("final_pdf_sha256").notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("verification_records_tenant_envelope_unique").on(table.tenantId, table.envelopeId),
    index("verification_records_tenant_envelope_idx").on(table.tenantId, table.envelopeId),
  ],
);

export type WebhookRow = typeof webhooks.$inferSelect;
export type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;
export type VerificationRecordRow = typeof verificationRecords.$inferSelect;
