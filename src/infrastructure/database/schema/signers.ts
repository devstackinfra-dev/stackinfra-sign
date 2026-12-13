import { index, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { tenants } from "./tenants";

export const SIGNER_STATUSES = [
  "pending",
  "invited",
  "viewed",
  "authenticated",
  "signed",
  "rejected",
  "expired",
] as const;

export type SignerStatus = (typeof SIGNER_STATUSES)[number];

export const SIGNER_AUTH_METHODS = ["email_otp"] as const;
export type SignerAuthMethod = (typeof SIGNER_AUTH_METHODS)[number];

export const signers = pgTable(
  "signers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    envelopeId: uuid("envelope_id").notNull(),
    name: text("name").notNull(),
    emailNormalized: text("email_normalized").notNull(),
    authMethod: text("auth_method").$type<SignerAuthMethod>().notNull().default("email_otp"),
    orderIndex: integer("order_index").notNull(),
    status: text("status").$type<SignerStatus>().notNull().default("pending"),
    accessTokenHash: text("access_token_hash"),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
    invitedAt: timestamp("invited_at", { withTimezone: true }),
    viewedAt: timestamp("viewed_at", { withTimezone: true }),
    authenticatedAt: timestamp("authenticated_at", { withTimezone: true }),
    signedAt: timestamp("signed_at", { withTimezone: true }),
    rejectedAt: timestamp("rejected_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("signers_tenant_id_id_unique").on(table.tenantId, table.id),
    unique("signers_tenant_envelope_id_unique").on(table.tenantId, table.envelopeId, table.id),
    unique("signers_tenant_envelope_order_unique").on(
      table.tenantId,
      table.envelopeId,
      table.orderIndex,
    ),
    unique("signers_tenant_envelope_email_unique").on(
      table.tenantId,
      table.envelopeId,
      table.emailNormalized,
    ),
    index("signers_tenant_envelope_status_idx").on(table.tenantId, table.envelopeId, table.status),
  ],
);

export type SignerRow = typeof signers.$inferSelect;
export type NewSignerRow = typeof signers.$inferInsert;
