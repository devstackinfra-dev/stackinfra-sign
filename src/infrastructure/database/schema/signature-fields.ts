import { boolean, doublePrecision, index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { tenants } from "./tenants";

export const SIGNATURE_FIELD_TYPES = ["signature", "initials", "date", "text"] as const;
export type SignatureFieldType = (typeof SIGNATURE_FIELD_TYPES)[number];

export const signatureFields = pgTable(
  "signature_fields",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    envelopeId: uuid("envelope_id").notNull(),
    documentId: uuid("document_id").notNull(),
    signerId: uuid("signer_id").notNull(),
    fieldType: text("field_type").$type<SignatureFieldType>().notNull().default("signature"),
    pageNumber: integer("page_number").notNull(),
    positionX: doublePrecision("position_x").notNull(),
    positionY: doublePrecision("position_y").notNull(),
    width: doublePrecision("width").notNull(),
    height: doublePrecision("height").notNull(),
    required: boolean("required").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("signature_fields_tenant_envelope_doc_page_idx").on(
      table.tenantId,
      table.envelopeId,
      table.documentId,
      table.pageNumber,
    ),
    index("signature_fields_tenant_envelope_signer_idx").on(
      table.tenantId,
      table.envelopeId,
      table.signerId,
    ),
  ],
);

export type SignatureFieldRow = typeof signatureFields.$inferSelect;
export type NewSignatureFieldRow = typeof signatureFields.$inferInsert;
