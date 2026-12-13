import { index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { tenants } from "./tenants";
import { users } from "./users";

export const ENVELOPE_STATUSES = [
  "draft",
  "pending",
  "partially_signed",
  "finalizing",
  "completed",
  "cancelled",
  "expired",
  "rejected",
  "voided",
] as const;

export type EnvelopeStatus = (typeof ENVELOPE_STATUSES)[number];

export const SIGNING_ORDERS = ["sequential", "parallel"] as const;
export type SigningOrder = (typeof SIGNING_ORDERS)[number];

export const envelopes = pgTable(
  "envelopes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    title: text("title").notNull(),
    externalReference: text("external_reference"),
    status: text("status").$type<EnvelopeStatus>().notNull().default("draft"),
    signingOrder: text("signing_order").$type<SigningOrder>().notNull().default("sequential"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    rejectedAt: timestamp("rejected_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("envelopes_tenant_id_id_unique").on(table.tenantId, table.id),
    index("envelopes_tenant_status_created_idx").on(
      table.tenantId,
      table.status,
      table.createdAt,
      table.id,
    ),
    index("envelopes_tenant_creator_created_idx").on(
      table.tenantId,
      table.createdByUserId,
      table.createdAt,
      table.id,
    ),
  ],
);

export type EnvelopeRow = typeof envelopes.$inferSelect;
export type NewEnvelopeRow = typeof envelopes.$inferInsert;
