import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import type { Readable } from "node:stream";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { sha256Hex } from "@/infrastructure/crypto";
import {
  type Database,
  documents,
  type DocumentStatus,
  withTenantTransaction,
} from "@/infrastructure/database";
import type { StorageProvider } from "@/infrastructure/storage";
import { appendAuditEvent } from "@/modules/audit";
import { AuthDomainError } from "@/modules/auth";
import { assertPermission } from "@/modules/members";
import { parseDocumentPolicyEnv } from "@/shared/validation/env";
import { findIdempotencyReplay, recordIdempotencyResult } from "./idempotency.service";
import {
  cleanupStaleTempFiles,
  computeStreamSha256Hex,
  DocumentValidationError,
  sanitizeOriginalFilename,
  streamToTempWithSha256,
  validatePdfTempFile,
} from "./pdf-validator";

export interface DocumentActor {
  tenantId: string;
  actorType: "user" | "api_key";
  actorId: string;
  role: string;
  userId: string | null;
}

export interface PublicDocumentMetadata {
  id: string;
  envelopeId: string | null;
  originalFilename: string;
  storageProvider: string;
  contentType: string;
  sizeBytes: number;
  sha256Hash: string | null;
  status: DocumentStatus;
  createdAt: string;
  validatedAt: string | null;
  deletedAt: string | null;
}

function toPublicDocument(row: typeof documents.$inferSelect): PublicDocumentMetadata {
  return {
    id: row.id,
    envelopeId: row.envelopeId,
    originalFilename: row.originalFilename,
    storageProvider: row.storageProvider,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    sha256Hash: row.sha256Hash,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    validatedAt: row.validatedAt ? row.validatedAt.toISOString() : null,
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const inflightIdempotency = new Map<
  string,
  Promise<{ requestHash: string; status: number; document: PublicDocumentMetadata }>
>();

export function buildDocumentObjectKey(tenantId: string, documentId: string): string {
  const randomPart = crypto.randomUUID();
  return `tenants/${tenantId}/original/${documentId}-${randomPart}.pdf`;
}

async function withStorageTimeout<T>(promise: Promise<T>, timeoutMs: number, op: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Timeout (${timeoutMs}ms) na operação de storage: ${op}`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function uploadDocumentFromStream(
  db: Database,
  storage: StorageProvider,
  actor: DocumentActor,
  input: {
    filename: string;
    stream: Readable;
    envelopeId?: string | null;
    idempotencyKey?: string | null;
    idempotencyRoute?: string;
    finalizeMultipart?: () => Promise<void>;
  },
): Promise<{ status: number; document: PublicDocumentMetadata }> {
  assertPermission(actor.role, "documents:write");

  const policy = parseDocumentPolicyEnv();
  const safeFilename = sanitizeOriginalFilename(input.filename);
  const envelopeId = input.envelopeId?.trim() || null;
  if (envelopeId && !UUID_REGEX.test(envelopeId)) {
    throw new DocumentValidationError(400, "VALIDATION_ERROR", "envelopeId inválido.");
  }
  const idempotencyRoute = input.idempotencyRoute ?? "POST:/api/v1/documents";

  // 1. Faz streaming para arquivo temporário calculando SHA-256 e impondo limite de tamanho
  const streamed = await streamToTempWithSha256(
    input.stream,
    policy.DOCUMENT_MAX_SIZE_BYTES,
    policy.DOCUMENT_UPLOAD_TIMEOUT_MS,
  );

  // Garante que partes extras do multipart (2º arquivo, excesso de campos/partes) sejam rejeitadas
  if (input.finalizeMultipart) {
    try {
      await input.finalizeMultipart();
    } catch (err) {
      await fsp.rm(streamed.tempPath, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  const requestHash = sha256Hex(
    `${safeFilename}:${envelopeId ?? ""}:${streamed.sha256Hex}`,
  );

  const executeUpload = async (): Promise<{
    requestHash: string;
    status: number;
    document: PublicDocumentMetadata;
  }> => {
    try {
      // 2. Verifica Idempotency-Key antes de criar novo registro
      if (input.idempotencyKey) {
        const replay = await withTenantTransaction(db, actor.tenantId, async (tx) =>
          findIdempotencyReplay(tx, {
            tenantId: actor.tenantId,
            route: idempotencyRoute,
            idempotencyKey: input.idempotencyKey!,
            requestHash,
          }),
        );
        if (replay) {
          return {
            requestHash,
            status: replay.status,
            document: replay.body.document as PublicDocumentMetadata,
          };
        }
      }

      // 3. Cria registro inicial em `upload_pending`
      const documentId = crypto.randomUUID();
      const objectKey = buildDocumentObjectKey(actor.tenantId, documentId);

      await withTenantTransaction(db, actor.tenantId, async (tx) => {
        await tx.insert(documents).values({
          id: documentId,
          tenantId: actor.tenantId,
          envelopeId,
          originalFilename: safeFilename,
          objectKey,
          storageProvider: storage.providerName,
          contentType: "application/pdf",
          sizeBytes: streamed.sizeBytes,
          sha256Hash: streamed.sha256Hex,
          status: "upload_pending",
          uploadedByUserId: actor.userId,
        });

        await appendAuditEvent(tx, {
          tenantId: actor.tenantId,
          envelopeId,
          eventType: "document.upload_started",
          actorType: actor.actorType,
          actorId: actor.actorId,
          metadata: {
            documentId,
            sizeBytes: streamed.sizeBytes,
          },
        });
      });

      // 4. Validação real do PDF (file-type + pdf-lib com controle de concorrência e timeout)
      try {
        await withTenantTransaction(db, actor.tenantId, async (tx) => {
          const [moved] = await tx
            .update(documents)
            .set({ status: "validating" })
            .where(
              and(
                eq(documents.id, documentId),
                eq(documents.tenantId, actor.tenantId),
                eq(documents.status, "upload_pending"),
              ),
            )
            .returning({ id: documents.id });

          if (!moved) {
            throw new AuthDomainError(
              409,
              "STATE_CONFLICT",
              "Documento foi alterado ou excluído antes da validação.",
            );
          }
        });

        await validatePdfTempFile(streamed.tempPath, {
          maxBytes: policy.DOCUMENT_MAX_SIZE_BYTES,
          maxConcurrency: policy.DOCUMENT_PDF_VALIDATION_MAX_CONCURRENCY,
          timeoutMs: policy.DOCUMENT_PDF_VALIDATION_TIMEOUT_MS,
        });
      } catch (err) {
        if (err instanceof AuthDomainError && err.code === "STATE_CONFLICT") {
          throw err;
        }
        const reason =
          err instanceof DocumentValidationError ? err.message : "PDF inválido ou rejeitado.";
        await withTenantTransaction(db, actor.tenantId, async (tx) => {
          const [rejected] = await tx
            .update(documents)
            .set({ status: "rejected", failureReason: reason })
            .where(
              and(
                eq(documents.id, documentId),
                eq(documents.tenantId, actor.tenantId),
                eq(documents.status, "validating"),
              ),
            )
            .returning({ id: documents.id });

          if (rejected) {
            await appendAuditEvent(tx, {
              tenantId: actor.tenantId,
              envelopeId,
              eventType: "document.upload_rejected",
              actorType: actor.actorType,
              actorId: actor.actorId,
              metadata: { documentId, reason },
            });
          }
        });
        throw err;
      }

      // 5. Envia para o storage privado (R2) via stream com timeout real
      try {
        await withTenantTransaction(db, actor.tenantId, async (tx) => {
          const [moved] = await tx
            .update(documents)
            .set({ status: "uploading" })
            .where(
              and(
                eq(documents.id, documentId),
                eq(documents.tenantId, actor.tenantId),
                eq(documents.status, "validating"),
              ),
            )
            .returning({ id: documents.id });

          if (!moved) {
            throw new AuthDomainError(
              409,
              "STATE_CONFLICT",
              "Documento foi alterado ou excluído antes do envio ao storage.",
            );
          }
        });

        const fileStream = fs.createReadStream(streamed.tempPath);
        try {
          await withStorageTimeout(
            storage.putObject({
              objectKey,
              body: fileStream,
              contentType: "application/pdf",
              contentLength: streamed.sizeBytes,
              sha256Base64: streamed.sha256Base64,
            }),
            policy.DOCUMENT_STORAGE_TIMEOUT_MS,
            "putObject",
          );
        } finally {
          fileStream.destroy();
        }

        // 6. Confirma existência e integridade real dos bytes armazenados no R2
        const head = await withStorageTimeout(
          storage.headObject(objectKey),
          policy.DOCUMENT_STORAGE_TIMEOUT_MS,
          "headObject",
        );
        if (!head.exists) {
          throw new Error("Objeto ausente no storage após upload.");
        }

        const storedStream = await withStorageTimeout(
          storage.getObjectStream(objectKey),
          policy.DOCUMENT_STORAGE_TIMEOUT_MS,
          "getObjectStream",
        );
        const storedIntegrity = await withStorageTimeout(
          computeStreamSha256Hex(storedStream),
          policy.DOCUMENT_STORAGE_TIMEOUT_MS,
          "computeStreamSha256Hex",
        );
        if (
          storedIntegrity.sha256Hex !== streamed.sha256Hex ||
          storedIntegrity.sizeBytes !== streamed.sizeBytes
        ) {
          await storage.deleteObject(objectKey).catch(() => undefined);
          throw new DocumentValidationError(
            422,
            "DOCUMENT_REJECTED",
            "Integridade divergente após armazenamento no R2.",
          );
        }
      } catch (err) {
        if (err instanceof AuthDomainError && err.code === "STATE_CONFLICT") {
          throw err;
        }
        const reason =
          err instanceof DocumentValidationError
            ? err.message
            : "Falha ao persistir ou verificar objeto no storage.";
        await withTenantTransaction(db, actor.tenantId, async (tx) => {
          const [markedFailed] = await tx
            .update(documents)
            .set({ status: "failed", failureReason: reason })
            .where(
              and(
                eq(documents.id, documentId),
                eq(documents.tenantId, actor.tenantId),
                eq(documents.status, "uploading"),
              ),
            )
            .returning({ id: documents.id });

          if (markedFailed) {
            await appendAuditEvent(tx, {
              tenantId: actor.tenantId,
              envelopeId,
              eventType: "document.upload_failed",
              actorType: actor.actorType,
              actorId: actor.actorId,
              metadata: { documentId, reason },
            });
          }
        });
        if (err instanceof DocumentValidationError) throw err;
        throw new AuthDomainError(502, "INTERNAL_ERROR", "Falha ao armazenar documento.");
      }

      // 7. Marca como `available` apenas se o estado ainda for `uploading` (protege contra DELETE/reconcile concorrente)
      let outcome: {
        duplicateObjectKey: string | null;
        conflictCleanupKey?: string | null;
        status: number;
        document?: PublicDocumentMetadata;
      };
      try {
        outcome = await withTenantTransaction(db, actor.tenantId, async (tx) => {
          const [updated] = await tx
            .update(documents)
            .set({
              status: "available",
              validatedAt: new Date(),
              failureReason: null,
            })
            .where(
              and(
                eq(documents.id, documentId),
                eq(documents.tenantId, actor.tenantId),
                eq(documents.status, "uploading"),
              ),
            )
            .returning();

          if (!updated) {
            return {
              duplicateObjectKey: null,
              conflictCleanupKey: objectKey,
              status: 409,
            };
          }

          const publicDoc = toPublicDocument(updated);

          if (input.idempotencyKey) {
            const { recorded } = await recordIdempotencyResult(tx, {
              tenantId: actor.tenantId,
              route: idempotencyRoute,
              idempotencyKey: input.idempotencyKey,
              requestHash,
              responseStatus: 201,
              responseBody: { document: publicDoc },
            });

            if (!recorded) {
              // Outro request concorrente já venceu a corrida de idempotência: descarta duplicata
              await tx
                .update(documents)
                .set({ status: "failed", failureReason: "Duplicata descartada por Idempotency-Key concorrente." })
                .where(and(eq(documents.id, documentId), eq(documents.tenantId, actor.tenantId)));

              const winner = await findIdempotencyReplay(tx, {
                tenantId: actor.tenantId,
                route: idempotencyRoute,
                idempotencyKey: input.idempotencyKey,
                requestHash,
              });
              return {
                duplicateObjectKey: objectKey,
                status: winner!.status,
                document: winner!.body.document as PublicDocumentMetadata,
              };
            }
          }

          await appendAuditEvent(tx, {
            tenantId: actor.tenantId,
            envelopeId,
            eventType: "document.upload_completed",
            actorType: actor.actorType,
            actorId: actor.actorId,
            metadata: {
              documentId,
              sha256Hash: publicDoc.sha256Hash,
              sizeBytes: publicDoc.sizeBytes,
            },
          });

          return {
            duplicateObjectKey: null,
            status: 201,
            document: publicDoc,
          };
        });
      } catch (dbErr) {
        // Falha ambígua após persistência no R2: nunca presumir que houve rollback.
        // Verifica no banco se o COMMIT já efetivou `available` antes de limpar o objeto.
        const persisted = await withTenantTransaction(db, actor.tenantId, async (tx) => {
          const [row] = await tx
            .select()
            .from(documents)
            .where(and(eq(documents.id, documentId), eq(documents.tenantId, actor.tenantId)))
            .limit(1);
          return row ?? null;
        }).catch(() => null);

        if (persisted?.status === "available") {
          return {
            requestHash,
            status: 201,
            document: toPublicDocument(persisted),
          };
        }

        if (persisted?.status === "uploading" || persisted?.status === "upload_pending") {
          await storage.deleteObject(objectKey).catch(() => undefined);
          await withTenantTransaction(db, actor.tenantId, async (tx) => {
            await tx
              .update(documents)
              .set({ status: "failed", failureReason: "Falha ao confirmar conclusão no banco de dados." })
              .where(
                and(
                  eq(documents.id, documentId),
                  eq(documents.tenantId, actor.tenantId),
                  inArray(documents.status, ["upload_pending", "uploading"]),
                ),
              );
          }).catch(() => undefined);
        }
        throw dbErr;
      }

      if (outcome.conflictCleanupKey) {
        await storage.deleteObject(outcome.conflictCleanupKey).catch(() => undefined);
        throw new AuthDomainError(
          409,
          "STATE_CONFLICT",
          "Documento foi alterado ou excluído durante a conclusão do upload.",
        );
      }

      if (outcome.duplicateObjectKey) {
        await storage.deleteObject(outcome.duplicateObjectKey).catch(() => undefined);
      }

      return { requestHash, status: outcome.status, document: outcome.document! };
    } finally {
      await fsp.rm(streamed.tempPath, { force: true }).catch(() => undefined);
    }
  };

  if (!input.idempotencyKey) {
    const res = await executeUpload();
    return { status: res.status, document: res.document };
  }

  const inflightKey = `${actor.tenantId}:${idempotencyRoute}:${input.idempotencyKey}`;
  const existingInflight = inflightIdempotency.get(inflightKey);
  if (existingInflight) {
    await fsp.rm(streamed.tempPath, { force: true }).catch(() => undefined);
    const winner = await existingInflight;
    if (winner.requestHash !== requestHash) {
      throw new AuthDomainError(
        409,
        "IDEMPOTENCY_CONFLICT",
        "Idempotency-Key já utilizada com payload diferente.",
      );
    }
    return { status: winner.status, document: winner.document };
  }

  const promise = executeUpload().finally(() => {
    inflightIdempotency.delete(inflightKey);
  });
  inflightIdempotency.set(inflightKey, promise);
  const res = await promise;
  return { status: res.status, document: res.document };
}

export async function listDocuments(
  db: Database,
  actor: DocumentActor,
): Promise<PublicDocumentMetadata[]> {
  assertPermission(actor.role, "documents:read");

  return withTenantTransaction(db, actor.tenantId, async (tx) => {
    const rows = await tx
      .select()
      .from(documents)
      .where(eq(documents.tenantId, actor.tenantId))
      .orderBy(desc(documents.createdAt));

    return rows.map(toPublicDocument);
  });
}

export async function getDocumentMetadata(
  db: Database,
  actor: DocumentActor,
  documentId: string,
): Promise<PublicDocumentMetadata> {
  assertPermission(actor.role, "documents:read");

  return withTenantTransaction(db, actor.tenantId, async (tx) => {
    const [row] = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.id, documentId), eq(documents.tenantId, actor.tenantId)))
      .limit(1);

    if (!row) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Documento não encontrado.");
    }

    return toPublicDocument(row);
  });
}

export async function authorizeDocumentDownload(
  db: Database,
  storage: StorageProvider,
  actor: DocumentActor,
  documentId: string,
): Promise<{ downloadUrl: string; expiresInSeconds: number }> {
  assertPermission(actor.role, "documents:read");

  const policy = parseDocumentPolicyEnv();
  const docRow = await withTenantTransaction(db, actor.tenantId, async (tx) => {
    const [row] = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.id, documentId), eq(documents.tenantId, actor.tenantId)))
      .limit(1);

    if (!row) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Documento não encontrado.");
    }

    if (row.status !== "available") {
      throw new AuthDomainError(
        409,
        "STATE_CONFLICT",
        "Documento ainda não está disponível para download.",
      );
    }

    return row;
  });

  const downloadUrl = await withStorageTimeout(
    storage.getSignedDownloadUrl(
      docRow.objectKey,
      policy.DOCUMENT_DOWNLOAD_URL_TTL_SECONDS,
      docRow.originalFilename,
    ),
    policy.DOCUMENT_STORAGE_TIMEOUT_MS,
    "getSignedDownloadUrl",
  );

  // Grava auditoria somente após geração bem-sucedida da URL assinada (sem registrar a URL)
  await withTenantTransaction(db, actor.tenantId, async (tx) => {
    await appendAuditEvent(tx, {
      tenantId: actor.tenantId,
      envelopeId: docRow.envelopeId,
      eventType: "document.downloaded",
      actorType: actor.actorType,
      actorId: actor.actorId,
      metadata: {
        documentId: docRow.id,
        ttlSeconds: policy.DOCUMENT_DOWNLOAD_URL_TTL_SECONDS,
      },
    });
  });

  return {
    downloadUrl,
    expiresInSeconds: policy.DOCUMENT_DOWNLOAD_URL_TTL_SECONDS,
  };
}

export async function softDeleteDocument(
  db: Database,
  actor: DocumentActor,
  documentId: string,
): Promise<PublicDocumentMetadata> {
  assertPermission(actor.role, "documents:delete");

  return withTenantTransaction(db, actor.tenantId, async (tx) => {
    const [existing] = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.id, documentId), eq(documents.tenantId, actor.tenantId)))
      .limit(1);

    if (!existing) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Documento não encontrado.");
    }

    if (existing.status === "deleted") {
      throw new AuthDomainError(409, "STATE_CONFLICT", "Documento já foi excluído.");
    }

    await appendAuditEvent(tx, {
      tenantId: actor.tenantId,
      envelopeId: existing.envelopeId,
      eventType: "document.delete_requested",
      actorType: actor.actorType,
      actorId: actor.actorId,
      metadata: { documentId: existing.id, previousStatus: existing.status },
    });

    const [updated] = await tx
      .update(documents)
      .set({
        status: "deleted",
        deletedAt: new Date(),
      })
      .where(
        and(
          eq(documents.id, documentId),
          eq(documents.tenantId, actor.tenantId),
          sql`${documents.status} <> 'deleted'`,
        ),
      )
      .returning();

    if (!updated) {
      throw new AuthDomainError(409, "STATE_CONFLICT", "Documento já foi excluído.");
    }

    await appendAuditEvent(tx, {
      tenantId: actor.tenantId,
      envelopeId: existing.envelopeId,
      eventType: "document.deleted",
      actorType: actor.actorType,
      actorId: actor.actorId,
      metadata: { documentId: existing.id },
    });

    return toPublicDocument(updated!);
  });
}

export async function retryFailedDocumentUpload(
  db: Database,
  storage: StorageProvider,
  actor: DocumentActor,
  documentId: string,
  input: {
    filename: string;
    stream: Readable;
    idempotencyKey?: string | null;
    finalizeMultipart?: () => Promise<void>;
  },
): Promise<{ status: number; document: PublicDocumentMetadata }> {
  assertPermission(actor.role, "documents:write");

  const existing = await getDocumentMetadata(db, actor, documentId);
  if (existing.status !== "failed") {
    throw new AuthDomainError(
      409,
      "STATE_CONFLICT",
      "Apenas documentos em estado failed podem ser reenviados.",
    );
  }

  // Novo upload gera um novo documentId, nova objectKey e escopo de idempotência isolado para retry
  return uploadDocumentFromStream(db, storage, actor, {
    filename: input.filename,
    stream: input.stream,
    envelopeId: existing.envelopeId,
    idempotencyKey: input.idempotencyKey,
    idempotencyRoute: `POST:/api/v1/documents/${documentId}/retry`,
    finalizeMultipart: input.finalizeMultipart,
  });
}

export async function reconcileTenantDocuments(
  db: Database,
  storage: StorageProvider,
  tenantId: string,
  staleThresholdMinutes = 15,
): Promise<{
  markedFailedIds: string[];
  orphanObjectKeysRemoved: string[];
  storageDeleteFailures: number;
  staleTempFilesRemoved: number;
}> {
  const policy = parseDocumentPolicyEnv();
  const cutoff = new Date(Date.now() - staleThresholdMinutes * 60 * 1000);
  const markedFailedIds: string[] = [];
  const orphanObjectKeysRemoved: string[] = [];
  let storageDeleteFailures = 0;

  const staleTempFilesRemoved = await cleanupStaleTempFiles(
    policy.DOCUMENT_TEMP_TTL_MINUTES * 60 * 1000,
  );

  const staleDocs = await withTenantTransaction(db, tenantId, async (tx) => {
    return tx
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.tenantId, tenantId),
          inArray(documents.status, ["upload_pending", "uploading", "validating"]),
          lt(documents.createdAt, cutoff),
        ),
      );
  });

  for (const doc of staleDocs) {
    const updatedId = await withTenantTransaction(db, tenantId, async (tx) => {
      const [updated] = await tx
        .update(documents)
        .set({
          status: "failed",
          failureReason: "Upload expirado antes da conclusão; reconciliado.",
        })
        .where(
          and(
            eq(documents.id, doc.id),
            eq(documents.tenantId, tenantId),
            inArray(documents.status, ["upload_pending", "uploading", "validating"]),
            lt(documents.createdAt, cutoff),
          ),
        )
        .returning({ id: documents.id });

      if (!updated) return null;

      await appendAuditEvent(tx, {
        tenantId,
        envelopeId: doc.envelopeId,
        eventType: "document.reconciled",
        actorType: "system",
        actorId: "reconciliation",
        metadata: { documentId: doc.id, action: "marked_failed_and_cleaned" },
      });

      return updated.id;
    });

    if (updatedId) {
      try {
        await withStorageTimeout(
          storage.deleteObject(doc.objectKey),
          policy.DOCUMENT_STORAGE_TIMEOUT_MS,
          "reconcile.deleteObject",
        );
      } catch {
        storageDeleteFailures += 1;
      }
      markedFailedIds.push(updatedId);
    }
  }

  // Varredura paginada por prefixo do tenant (evita carregar todo o bucket em memória)
  const prefix = `tenants/${tenantId}/original/`;
  let continuationToken: string | undefined;
  let legacyListedOnce = false;

  do {
    let pageObjects: Array<{ objectKey: string; sizeBytes: number }>;
    if (storage.listObjectsPage) {
      const page = await withStorageTimeout(
        storage.listObjectsPage(prefix, continuationToken, 200),
        policy.DOCUMENT_STORAGE_TIMEOUT_MS,
        "reconcile.listObjectsPage",
      );
      pageObjects = page.objects;
      continuationToken = page.nextContinuationToken;
    } else {
      if (legacyListedOnce) break;
      legacyListedOnce = true;
      pageObjects = await withStorageTimeout(
        storage.listObjects(prefix),
        policy.DOCUMENT_STORAGE_TIMEOUT_MS,
        "reconcile.listObjects",
      );
      continuationToken = undefined;
    }

    if (pageObjects.length === 0) continue;

    const pageKeys = pageObjects.map((o) => o.objectKey);
    const knownRows = await withTenantTransaction(db, tenantId, async (tx) =>
      tx
        .select({ objectKey: documents.objectKey, status: documents.status })
        .from(documents)
        .where(and(eq(documents.tenantId, tenantId), inArray(documents.objectKey, pageKeys))),
    );
    const knownMap = new Map(knownRows.map((r) => [r.objectKey, r.status]));

    for (const obj of pageObjects) {
      const status = knownMap.get(obj.objectKey);
      // Nunca remove objetos de documentos `available` ou `deleted` (exclusão é lógica)
      if (!status || status === "rejected" || status === "failed") {
        try {
          await withStorageTimeout(
            storage.deleteObject(obj.objectKey),
            policy.DOCUMENT_STORAGE_TIMEOUT_MS,
            "reconcile.deleteOrphan",
          );
          orphanObjectKeysRemoved.push(obj.objectKey);
          await withTenantTransaction(db, tenantId, async (tx) => {
            await appendAuditEvent(tx, {
              tenantId,
              eventType: "document.reconciled",
              actorType: "system",
              actorId: "reconciliation",
              metadata: { action: "orphan_object_removed", sizeBytes: obj.sizeBytes },
            });
          });
        } catch {
          storageDeleteFailures += 1;
        }
      }
    }
  } while (continuationToken);

  return {
    markedFailedIds,
    orphanObjectKeysRemoved,
    storageDeleteFailures,
    staleTempFilesRemoved,
  };
}

// Re-exporta sql para uso futuro em queries customizadas se necessário
export { sql };
