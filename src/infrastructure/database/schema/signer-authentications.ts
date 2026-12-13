import { index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { tenants } from "./tenants";
import type { SignerAuthMethod } from "./signers";

export const signerAuthentications = pgTable(
  "signer_authentications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    envelopeId: uuid("envelope_id").notNull(),
    signerId: uuid("signer_id").notNull(),
    method: text("method").$type<SignerAuthMethod>().notNull().default("email_otp"),
    challengeHash: text("challenge_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("signer_auth_tenant_signer_created_idx").on(
      table.tenantId,
      table.envelopeId,
      table.signerId,
      table.createdAt,
    ),
  ],
);

export type SignerAuthenticationRow = typeof signerAuthentications.$inferSelect;
export type NewSignerAuthenticationRow = typeof signerAuthentications.$inferInsert;
