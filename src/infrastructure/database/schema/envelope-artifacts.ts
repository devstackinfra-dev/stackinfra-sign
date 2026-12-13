import { bigint, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { tenants } from "./tenants";

export const ENVELOPE_ARTIFACT_TYPES = ["original_reference", "final_pdf"] as const;
export type EnvelopeArtifactType = (typeof ENVELOPE_ARTIFACT_TYPES)[number];

export const envelopeArtifacts = pgTable(
  "envelope_artifacts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    envelopeId: uuid("envelope_id").notNull(),
    documentId: uuid("document_id"),
    artifactType: text("artifact_type").$type<EnvelopeArtifactType>().notNull(),
    objectKey: text("object_key").notNull().unique(),
    sha256Hash: text("sha256_hash").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    contentType: text("content_type").notNull().default("application/pdf"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("envelope_artifacts_tenant_envelope_idx").on(
      table.tenantId,
      table.envelopeId,
      table.createdAt,
    ),
  ],
);

export type EnvelopeArtifactRow = typeof envelopeArtifacts.$inferSelect;
export type NewEnvelopeArtifactRow = typeof envelopeArtifacts.$inferInsert;
