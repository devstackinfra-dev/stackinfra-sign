import { bigint, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { tenants } from "./tenants";
import { users } from "./users";

export const DOCUMENT_STATUSES = [
  "upload_pending",
  "uploading",
  "validating",
  "available",
  "failed",
  "rejected",
  "deleted",
] as const;

export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const documents = pgTable(
  "documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    envelopeId: uuid("envelope_id"),
    originalFilename: text("original_filename").notNull(),
    objectKey: text("object_key").notNull().unique(),
    storageProvider: text("storage_provider").notNull().default("cloudflare_r2"),
    contentType: text("content_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull().default(0),
    sha256Hash: text("sha256_hash"),
    status: text("status").$type<DocumentStatus>().notNull().default("upload_pending"),
    uploadedByUserId: uuid("uploaded_by_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    failureReason: text("failure_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    validatedAt: timestamp("validated_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("documents_tenant_envelope_idx").on(table.tenantId, table.envelopeId),
    index("documents_tenant_status_created_idx").on(
      table.tenantId,
      table.status,
      table.createdAt,
    ),
  ],
);

export type DocumentRow = typeof documents.$inferSelect;
export type NewDocumentRow = typeof documents.$inferInsert;
