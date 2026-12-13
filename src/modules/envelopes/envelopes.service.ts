import crypto from "node:crypto";
import { and, asc, desc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { generateOpaqueToken, sha256Hex } from "@/infrastructure/crypto";
import {
  auditEvents,
  type Database,
  type DatabaseTransaction,
  documents,
  envelopeArtifacts,
  envelopes,
  type EnvelopeStatus,
  idempotencyKeys,
  signatureFields,
  signers,
  type TenantRole,
  verificationRecords,
  withTenantTransaction,
} from "@/infrastructure/database";
import { enqueueOutboxEvent } from "@/infrastructure/outbox";
import { appendAuditEvent } from "@/modules/audit";
import { AuthDomainError } from "@/modules/auth";
import type {
  CreateEnvelopeInput,
  CreateFieldInput,
  CreateSignerInput,
  UpdateEnvelopeInput,
  UpdateFieldInput,
  UpdateSignerInput,
} from "./schemas";

export interface EnvelopeActor {
  tenantId: string;
  actorType: "user" | "api_key";
  userId: string | null;
  apiKeyId?: string | null;
  role: TenantRole | "api_key";
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function assertEnvelopeReadAccess(actor: EnvelopeActor, envelope: { createdByUserId: string | null }): void {
  if (actor.role === "owner" || actor.role === "admin" || actor.role === "viewer" || actor.role === "api_key") {
    return;
  }
  if (actor.role === "member") {
    if (!actor.userId || envelope.createdByUserId !== actor.userId) {
      throw new AuthDomainError(403, "FORBIDDEN", "Acesso negado a envelopes de terceiros.");
    }
    return;
  }
  throw new AuthDomainError(403, "FORBIDDEN", "Permissão insuficiente.");
}

function assertEnvelopeWriteAccess(actor: EnvelopeActor, envelope: { createdByUserId: string | null }): void {
  if (actor.role === "viewer") {
    throw new AuthDomainError(403, "FORBIDDEN", "Papel viewer possui permissão somente leitura.");
  }
  if (actor.role === "owner" || actor.role === "admin" || actor.role === "api_key") {
    return;
  }
  if (actor.role === "member") {
    if (!actor.userId || envelope.createdByUserId !== actor.userId) {
      throw new AuthDomainError(403, "FORBIDDEN", "Membros só podem alterar envelopes criados por si mesmos.");
    }
    return;
  }
  throw new AuthDomainError(403, "FORBIDDEN", "Permissão insuficiente.");
}

function assertCanCancelEnvelope(actor: EnvelopeActor): void {
  if (actor.role === "owner" || actor.role === "admin" || actor.role === "api_key") {
    return;
  }
  throw new AuthDomainError(403, "FORBIDDEN", "Apenas owner ou admin podem cancelar envelopes.");
}

function assertCanCreateEnvelope(actor: EnvelopeActor): void {
  if (actor.role === "viewer") {
    throw new AuthDomainError(403, "FORBIDDEN", "Papel viewer não pode criar envelopes.");
  }
}

function sanitizeSignerForAdmin(s: typeof signers.$inferSelect) {
  return {
    id: s.id,
    envelope_id: s.envelopeId,
    name: s.name,
    email: s.emailNormalized,
    auth_method: s.authMethod,
    order: s.orderIndex,
    status: s.status,
    invited_at: s.invitedAt?.toISOString() ?? null,
    viewed_at: s.viewedAt?.toISOString() ?? null,
    authenticated_at: s.authenticatedAt?.toISOString() ?? null,
    signed_at: s.signedAt?.toISOString() ?? null,
    rejected_at: s.rejectedAt?.toISOString() ?? null,
    created_at: s.createdAt.toISOString(),
  };
}

function serializeEnvelope(e: typeof envelopes.$inferSelect) {
  return {
    id: e.id,
    tenant_id: e.tenantId,
    title: e.title,
    external_reference: e.externalReference,
    status: e.status,
    signing_order: e.signingOrder,
    created_by_user_id: e.createdByUserId,
    expires_at: e.expiresAt?.toISOString() ?? null,
    sent_at: e.sentAt?.toISOString() ?? null,
    completed_at: e.completedAt?.toISOString() ?? null,
    cancelled_at: e.cancelledAt?.toISOString() ?? null,
    rejected_at: e.rejectedAt?.toISOString() ?? null,
    created_at: e.createdAt.toISOString(),
    updated_at: e.updatedAt.toISOString(),
  };
}

function computeIdempotencyHash(payload: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

async function runIdempotent<T extends Record<string, unknown>>(
  tx: DatabaseTransaction,
  tenantId: string,
  route: string,
  idempotencyKey: string,
  requestHash: string,
  status: number,
  computeBody: () => Promise<T>,
): Promise<{ status: number; body: Record<string, unknown>; replayed: boolean }> {
  const key = idempotencyKey.trim();
  if (!key || key.length > 255) {
    throw new AuthDomainError(400, "VALIDATION_ERROR", "Cabeçalho Idempotency-Key obrigatório.");
  }

  const findExisting = async () => {
    const rows = await tx
      .select()
      .from(idempotencyKeys)
      .where(
        and(
          eq(idempotencyKeys.tenantId, tenantId),
          eq(idempotencyKeys.route, route),
          eq(idempotencyKeys.idempotencyKey, key),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  };

  const existing = await findExisting();
  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw new AuthDomainError(
        409,
        "IDEMPOTENCY_CONFLICT",
        "Idempotency-Key já utilizada com parâmetros diferentes.",
      );
    }
    return { status: existing.responseStatus, body: existing.responseBodyJson, replayed: true };
  }

  const body = await computeBody();

  const inserted = await tx.execute(sql`
    INSERT INTO public.idempotency_keys (
      tenant_id, route, idempotency_key, request_hash, response_status, response_body_json
    )
    VALUES (${tenantId}, ${route}, ${key}, ${requestHash}, ${status}, ${JSON.stringify(body)}::jsonb)
    ON CONFLICT (tenant_id, route, idempotency_key) DO NOTHING
    RETURNING id
  `);

  if (inserted.rows.length === 0) {
    const winner = await findExisting();
    if (!winner) {
      throw new AuthDomainError(500, "INTERNAL_ERROR", "Falha ao resolver conflito de idempotência.");
    }
    if (winner.requestHash !== requestHash) {
      throw new AuthDomainError(
        409,
        "IDEMPOTENCY_CONFLICT",
        "Idempotency-Key já utilizada com parâmetros diferentes.",
      );
    }
    return { status: winner.responseStatus, body: winner.responseBodyJson, replayed: true };
  }

  return { status, body, replayed: false };
}

async function loadEnvelopeForWrite(
  tx: DatabaseTransaction,
  actor: EnvelopeActor,
  envelopeId: string,
  requireDraft: boolean,
) {
  const rows = await tx
    .select()
    .from(envelopes)
    .where(and(eq(envelopes.tenantId, actor.tenantId), eq(envelopes.id, envelopeId)))
    .for("update")
    .limit(1);

  const env = rows[0];
  if (!env) {
    throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Envelope não encontrado.");
  }
  assertEnvelopeWriteAccess(actor, env);
  if (requireDraft && env.status !== "draft") {
    throw new AuthDomainError(
      409,
      "STATE_CONFLICT",
      "Alterações em documentos, signatários ou campos são permitidas apenas enquanto o envelope está em draft.",
    );
  }
  return env;
}

export async function createEnvelope(
  db: Database,
  actor: EnvelopeActor,
  input: CreateEnvelopeInput,
  idempotencyKey: string,
) {
  assertCanCreateEnvelope(actor);
  const requestHash = computeIdempotencyHash(input);

  return withTenantTransaction(db, actor.tenantId, async (tx) =>
    runIdempotent(tx, actor.tenantId, "POST:/api/v1/envelopes", idempotencyKey, requestHash, 201, async () => {
      const expiresAt = input.expires_at ? new Date(input.expires_at) : null;
      if (expiresAt && expiresAt.getTime() <= Date.now()) {
        throw new AuthDomainError(400, "VALIDATION_ERROR", "Data de expiração deve ser futura.");
      }

      const [created] = await tx
        .insert(envelopes)
        .values({
          tenantId: actor.tenantId,
          title: input.title,
          externalReference: input.external_reference ?? null,
          signingOrder: input.signing_order,
          createdByUserId: actor.userId,
          expiresAt,
        })
        .returning();

      const createdSigners: ReturnType<typeof sanitizeSignerForAdmin>[] = [];
      if (input.signers && input.signers.length > 0) {
        const seenEmails = new Set<string>();
        const seenOrders = new Set<number>();

        for (let i = 0; i < input.signers.length; i++) {
          const s = input.signers[i]!;
          const email = normalizeEmail(s.email);
          const order = s.order ?? i + 1;
          if (seenEmails.has(email)) {
            throw new AuthDomainError(409, "STATE_CONFLICT", `Signatário duplicado no envelope: ${email}.`);
          }
          if (seenOrders.has(order)) {
            throw new AuthDomainError(409, "STATE_CONFLICT", `Ordem de assinatura duplicada: ${order}.`);
          }
          seenEmails.add(email);
          seenOrders.add(order);

          const [insertedSigner] = await tx
            .insert(signers)
            .values({
              tenantId: actor.tenantId,
              envelopeId: created!.id,
              name: s.name,
              emailNormalized: email,
              authMethod: s.auth_method,
              orderIndex: order,
            })
            .returning();
          createdSigners.push(sanitizeSignerForAdmin(insertedSigner!));
        }
      }

      await appendAuditEvent(tx, {
        tenantId: actor.tenantId,
        envelopeId: created!.id,
        eventType: "envelope.created",
        actorType: actor.actorType,
        actorId: actor.userId ?? actor.apiKeyId ?? null,
        metadata: {
          title: created!.title,
          signing_order: created!.signingOrder,
          signers_count: createdSigners.length,
        },
      });

      await enqueueOutboxEvent(tx, {
        tenantId: actor.tenantId,
        aggregateType: "envelope",
        aggregateId: created!.id,
        eventType: "webhook.dispatch",
        payload: {
          webhook_event: "envelope.created",
          envelope_id: created!.id,
          status: created!.status,
        },
      });

      return {
        ...serializeEnvelope(created!),
        signers: createdSigners,
      };
    }),
  );
}

export async function listEnvelopes(
  db: Database,
  actor: EnvelopeActor,
  options: { status?: EnvelopeStatus; cursor?: string; limit?: number } = {},
) {
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);

  return withTenantTransaction(db, actor.tenantId, async (tx) => {
    const conditions = [eq(envelopes.tenantId, actor.tenantId)];
    if (options.status) {
      conditions.push(eq(envelopes.status, options.status));
    }
    if (actor.role === "member") {
      if (!actor.userId) {
        return { items: [], next_cursor: null };
      }
      conditions.push(eq(envelopes.createdByUserId, actor.userId));
    }

    if (options.cursor) {
      const [tsStr, idStr] = options.cursor.split("|");
      const ts = tsStr ? new Date(tsStr) : null;
      if (ts && !Number.isNaN(ts.getTime()) && idStr) {
        conditions.push(
          or(
            lt(envelopes.createdAt, ts),
            and(eq(envelopes.createdAt, ts), lt(envelopes.id, idStr)),
          )!,
        );
      }
    }

    const rows = await tx
      .select()
      .from(envelopes)
      .where(and(...conditions))
      .orderBy(desc(envelopes.createdAt), desc(envelopes.id))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const last = pageRows[pageRows.length - 1];
    const nextCursor = hasMore && last ? `${last.createdAt.toISOString()}|${last.id}` : null;

    return {
      items: pageRows.map(serializeEnvelope),
      next_cursor: nextCursor,
    };
  });
}

export async function getEnvelopeDetails(db: Database, actor: EnvelopeActor, envelopeId: string) {
  return withTenantTransaction(db, actor.tenantId, async (tx) => {
    const [env] = await tx
      .select()
      .from(envelopes)
      .where(and(eq(envelopes.tenantId, actor.tenantId), eq(envelopes.id, envelopeId)))
      .limit(1);

    if (!env) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Envelope não encontrado.");
    }
    assertEnvelopeReadAccess(actor, env);

    const [envDocs, envSigners, envFields, envArtifacts, envVerification] = await Promise.all([
      tx
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.tenantId, actor.tenantId),
            eq(documents.envelopeId, envelopeId),
            isNull(documents.deletedAt),
          ),
        )
        .orderBy(asc(documents.createdAt)),
      tx
        .select()
        .from(signers)
        .where(and(eq(signers.tenantId, actor.tenantId), eq(signers.envelopeId, envelopeId)))
        .orderBy(asc(signers.orderIndex)),
      tx
        .select()
        .from(signatureFields)
        .where(and(eq(signatureFields.tenantId, actor.tenantId), eq(signatureFields.envelopeId, envelopeId)))
        .orderBy(asc(signatureFields.pageNumber), asc(signatureFields.createdAt)),
      tx
        .select()
        .from(envelopeArtifacts)
        .where(and(eq(envelopeArtifacts.tenantId, actor.tenantId), eq(envelopeArtifacts.envelopeId, envelopeId)))
        .orderBy(asc(envelopeArtifacts.createdAt)),
      tx
        .select({ code: verificationRecords.code })
        .from(verificationRecords)
        .where(
          and(
            eq(verificationRecords.tenantId, actor.tenantId),
            eq(verificationRecords.envelopeId, envelopeId),
          ),
        )
        .limit(1),
    ]);

    return {
      ...serializeEnvelope(env),
      verification_code: envVerification[0]?.code ?? null,
      documents: envDocs.map((d) => ({
        id: d.id,
        original_filename: d.originalFilename,
        size_bytes: d.sizeBytes,
        sha256_hash: d.sha256Hash,
        status: d.status,
        created_at: d.createdAt.toISOString(),
      })),
      signers: envSigners.map(sanitizeSignerForAdmin),
      fields: envFields.map((f) => ({
        id: f.id,
        document_id: f.documentId,
        signer_id: f.signerId,
        field_type: f.fieldType,
        page_number: f.pageNumber,
        position_x: f.positionX,
        position_y: f.positionY,
        width: f.width,
        height: f.height,
        required: f.required,
      })),
      artifacts: envArtifacts.map((a) => ({
        id: a.id,
        document_id: a.documentId,
        artifact_type: a.artifactType,
        sha256_hash: a.sha256Hash,
        size_bytes: a.sizeBytes,
        created_at: a.createdAt.toISOString(),
      })),
    };
  });
}

export async function updateEnvelopeDraft(
  db: Database,
  actor: EnvelopeActor,
  envelopeId: string,
  input: UpdateEnvelopeInput,
) {
  return withTenantTransaction(db, actor.tenantId, async (tx) => {
    const env = await loadEnvelopeForWrite(tx, actor, envelopeId, true);
    const expiresAt =
      input.expires_at === undefined ? env.expiresAt : input.expires_at ? new Date(input.expires_at) : null;
    if (expiresAt && expiresAt.getTime() <= Date.now()) {
      throw new AuthDomainError(400, "VALIDATION_ERROR", "Data de expiração deve ser futura.");
    }

    const [updated] = await tx
      .update(envelopes)
      .set({
        title: input.title ?? env.title,
        externalReference:
          input.external_reference === undefined ? env.externalReference : input.external_reference,
        signingOrder: input.signing_order ?? env.signingOrder,
        expiresAt,
        updatedAt: new Date(),
      })
      .where(and(eq(envelopes.tenantId, actor.tenantId), eq(envelopes.id, envelopeId)))
      .returning();

    return serializeEnvelope(updated!);
  });
}

export async function attachDocumentToEnvelope(
  db: Database,
  actor: EnvelopeActor,
  envelopeId: string,
  documentId: string,
) {
  return withTenantTransaction(db, actor.tenantId, async (tx) => {
    await loadEnvelopeForWrite(tx, actor, envelopeId, true);

    const [doc] = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.tenantId, actor.tenantId), eq(documents.id, documentId)))
      .for("update")
      .limit(1);

    if (!doc || doc.status !== "available" || doc.deletedAt) {
      throw new AuthDomainError(
        409,
        "STATE_CONFLICT",
        "Somente documentos em estado available do mesmo tenant podem ser associados.",
      );
    }
    if (doc.envelopeId && doc.envelopeId !== envelopeId) {
      throw new AuthDomainError(409, "STATE_CONFLICT", "Documento já está associado a outro envelope.");
    }

    const [updated] = await tx
      .update(documents)
      .set({ envelopeId })
      .where(and(eq(documents.tenantId, actor.tenantId), eq(documents.id, documentId)))
      .returning();

    return {
      id: updated!.id,
      envelope_id: updated!.envelopeId,
      original_filename: updated!.originalFilename,
      sha256_hash: updated!.sha256Hash,
      status: updated!.status,
    };
  });
}

export async function detachDocumentFromEnvelope(
  db: Database,
  actor: EnvelopeActor,
  envelopeId: string,
  documentId: string,
) {
  return withTenantTransaction(db, actor.tenantId, async (tx) => {
    await loadEnvelopeForWrite(tx, actor, envelopeId, true);

    const [doc] = await tx
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.tenantId, actor.tenantId),
          eq(documents.id, documentId),
          eq(documents.envelopeId, envelopeId),
        ),
      )
      .for("update")
      .limit(1);

    if (!doc) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Documento não está associado a este envelope.");
    }

    // Remove campos de rascunho associados a este documento antes de desvincular (respeitando FK ON DELETE RESTRICT)
    await tx
      .delete(signatureFields)
      .where(
        and(
          eq(signatureFields.tenantId, actor.tenantId),
          eq(signatureFields.envelopeId, envelopeId),
          eq(signatureFields.documentId, documentId),
        ),
      );

    await tx
      .update(documents)
      .set({ envelopeId: null })
      .where(and(eq(documents.tenantId, actor.tenantId), eq(documents.id, documentId)));

    return { detached: true, document_id: documentId };
  });
}

export async function addSignerToEnvelope(
  db: Database,
  actor: EnvelopeActor,
  envelopeId: string,
  input: CreateSignerInput,
) {
  return withTenantTransaction(db, actor.tenantId, async (tx) => {
    await loadEnvelopeForWrite(tx, actor, envelopeId, true);

    const existing = await tx
      .select()
      .from(signers)
      .where(and(eq(signers.tenantId, actor.tenantId), eq(signers.envelopeId, envelopeId)));

    const email = normalizeEmail(input.email);
    if (existing.some((s) => s.emailNormalized === email)) {
      throw new AuthDomainError(409, "STATE_CONFLICT", "Este e-mail já está cadastrado neste envelope.");
    }

    const nextOrder =
      input.order ?? (existing.length > 0 ? Math.max(...existing.map((s) => s.orderIndex)) + 1 : 1);
    if (existing.some((s) => s.orderIndex === nextOrder)) {
      throw new AuthDomainError(409, "STATE_CONFLICT", "Ordem de assinatura já utilizada neste envelope.");
    }

    const [created] = await tx
      .insert(signers)
      .values({
        tenantId: actor.tenantId,
        envelopeId,
        name: input.name,
        emailNormalized: email,
        authMethod: input.auth_method,
        orderIndex: nextOrder,
      })
      .returning();

    return sanitizeSignerForAdmin(created!);
  });
}

export async function updateEnvelopeSigner(
  db: Database,
  actor: EnvelopeActor,
  envelopeId: string,
  signerId: string,
  input: UpdateSignerInput,
) {
  return withTenantTransaction(db, actor.tenantId, async (tx) => {
    await loadEnvelopeForWrite(tx, actor, envelopeId, true);

    const [existing] = await tx
      .select()
      .from(signers)
      .where(
        and(
          eq(signers.tenantId, actor.tenantId),
          eq(signers.envelopeId, envelopeId),
          eq(signers.id, signerId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Signatário não encontrado neste envelope.");
    }

    const nextEmail = input.email ? normalizeEmail(input.email) : existing.emailNormalized;
    const nextOrder = input.order ?? existing.orderIndex;

    try {
      const [updated] = await tx
        .update(signers)
        .set({
          name: input.name ?? existing.name,
          emailNormalized: nextEmail,
          orderIndex: nextOrder,
          updatedAt: new Date(),
        })
        .where(and(eq(signers.tenantId, actor.tenantId), eq(signers.id, signerId)))
        .returning();

      return sanitizeSignerForAdmin(updated!);
    } catch (err) {
      const pgCode = (err as { code?: string; cause?: { code?: string } }).code ??
        (err as { cause?: { code?: string } }).cause?.code;
      if (pgCode === "23505") {
        throw new AuthDomainError(409, "STATE_CONFLICT", "Conflito de e-mail ou ordem de signatário.");
      }
      throw err;
    }
  });
}

export async function removeEnvelopeSigner(
  db: Database,
  actor: EnvelopeActor,
  envelopeId: string,
  signerId: string,
) {
  return withTenantTransaction(db, actor.tenantId, async (tx) => {
    await loadEnvelopeForWrite(tx, actor, envelopeId, true);

    await tx
      .delete(signatureFields)
      .where(
        and(
          eq(signatureFields.tenantId, actor.tenantId),
          eq(signatureFields.envelopeId, envelopeId),
          eq(signatureFields.signerId, signerId),
        ),
      );

    const deleted = await tx
      .delete(signers)
      .where(
        and(
          eq(signers.tenantId, actor.tenantId),
          eq(signers.envelopeId, envelopeId),
          eq(signers.id, signerId),
        ),
      )
      .returning({ id: signers.id });

    if (deleted.length === 0) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Signatário não encontrado neste envelope.");
    }
    return { deleted: true, signer_id: signerId };
  });
}

export async function addSignatureField(
  db: Database,
  actor: EnvelopeActor,
  envelopeId: string,
  input: CreateFieldInput,
) {
  return withTenantTransaction(db, actor.tenantId, async (tx) => {
    await loadEnvelopeForWrite(tx, actor, envelopeId, true);

    try {
      const [created] = await tx
        .insert(signatureFields)
        .values({
          tenantId: actor.tenantId,
          envelopeId,
          documentId: input.document_id,
          signerId: input.signer_id,
          fieldType: input.field_type,
          pageNumber: input.page_number,
          positionX: input.position_x,
          positionY: input.position_y,
          width: input.width,
          height: input.height,
          required: input.required,
        })
        .returning();

      return {
        id: created!.id,
        envelope_id: created!.envelopeId,
        document_id: created!.documentId,
        signer_id: created!.signerId,
        field_type: created!.fieldType,
        page_number: created!.pageNumber,
        position_x: created!.positionX,
        position_y: created!.positionY,
        width: created!.width,
        height: created!.height,
        required: created!.required,
      };
    } catch (err) {
      const pgCode = (err as { code?: string; cause?: { code?: string } }).code ??
        (err as { cause?: { code?: string } }).cause?.code;
      if (pgCode === "23503") {
        throw new AuthDomainError(
          409,
          "STATE_CONFLICT",
          "Documento ou signatário não pertencem a este envelope.",
        );
      }
      throw err;
    }
  });
}

export async function updateSignatureField(
  db: Database,
  actor: EnvelopeActor,
  envelopeId: string,
  fieldId: string,
  input: UpdateFieldInput,
) {
  return withTenantTransaction(db, actor.tenantId, async (tx) => {
    await loadEnvelopeForWrite(tx, actor, envelopeId, true);

    const [existing] = await tx
      .select()
      .from(signatureFields)
      .where(
        and(
          eq(signatureFields.tenantId, actor.tenantId),
          eq(signatureFields.envelopeId, envelopeId),
          eq(signatureFields.id, fieldId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Campo de assinatura não encontrado.");
    }

    const nextX = input.position_x ?? existing.positionX;
    const nextY = input.position_y ?? existing.positionY;
    const nextW = input.width ?? existing.width;
    const nextH = input.height ?? existing.height;
    if (nextX + nextW > 1.000001 || nextY + nextH > 1.000001) {
      throw new AuthDomainError(400, "VALIDATION_ERROR", "Coordenadas ultrapassam os limites 0..1.");
    }

    const [updated] = await tx
      .update(signatureFields)
      .set({
        fieldType: input.field_type ?? existing.fieldType,
        pageNumber: input.page_number ?? existing.pageNumber,
        positionX: nextX,
        positionY: nextY,
        width: nextW,
        height: nextH,
        required: input.required ?? existing.required,
      })
      .where(and(eq(signatureFields.tenantId, actor.tenantId), eq(signatureFields.id, fieldId)))
      .returning();

    return {
      id: updated!.id,
      envelope_id: updated!.envelopeId,
      document_id: updated!.documentId,
      signer_id: updated!.signerId,
      field_type: updated!.fieldType,
      page_number: updated!.pageNumber,
      position_x: updated!.positionX,
      position_y: updated!.positionY,
      width: updated!.width,
      height: updated!.height,
      required: updated!.required,
    };
  });
}

export async function removeSignatureField(
  db: Database,
  actor: EnvelopeActor,
  envelopeId: string,
  fieldId: string,
) {
  return withTenantTransaction(db, actor.tenantId, async (tx) => {
    await loadEnvelopeForWrite(tx, actor, envelopeId, true);

    const deleted = await tx
      .delete(signatureFields)
      .where(
        and(
          eq(signatureFields.tenantId, actor.tenantId),
          eq(signatureFields.envelopeId, envelopeId),
          eq(signatureFields.id, fieldId),
        ),
      )
      .returning({ id: signatureFields.id });

    if (deleted.length === 0) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Campo de assinatura não encontrado.");
    }
    return { deleted: true, field_id: fieldId };
  });
}

export async function sendEnvelope(
  db: Database,
  actor: EnvelopeActor,
  envelopeId: string,
  idempotencyKey: string,
) {
  const route = `POST:/api/v1/envelopes/${envelopeId}/send`;
  const requestHash = computeIdempotencyHash({ envelopeId, action: "send" });

  return withTenantTransaction(db, actor.tenantId, async (tx) =>
    runIdempotent(tx, actor.tenantId, route, idempotencyKey, requestHash, 200, async () => {
      const env = await loadEnvelopeForWrite(tx, actor, envelopeId, true);

      const envDocs = await tx
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.tenantId, actor.tenantId),
            eq(documents.envelopeId, envelopeId),
            eq(documents.status, "available"),
            isNull(documents.deletedAt),
          ),
        );

      if (envDocs.length === 0) {
        throw new AuthDomainError(
          409,
          "STATE_CONFLICT",
          "Envelope precisa de pelo menos um documento available antes do envio.",
        );
      }

      const envSigners = await tx
        .select()
        .from(signers)
        .where(and(eq(signers.tenantId, actor.tenantId), eq(signers.envelopeId, envelopeId)))
        .orderBy(asc(signers.orderIndex));

      if (envSigners.length === 0) {
        throw new AuthDomainError(
          409,
          "STATE_CONFLICT",
          "Envelope precisa de pelo menos um signatário antes do envio.",
        );
      }

      const now = new Date();
      const defaultExpiry = env.expiresAt ?? new Date(now.getTime() + 14 * 24 * 3600_000);

      // Registra referências imutáveis dos documentos originais
      for (const doc of envDocs) {
        await tx
          .insert(envelopeArtifacts)
          .values({
            tenantId: actor.tenantId,
            envelopeId,
            documentId: doc.id,
            artifactType: "original_reference",
            objectKey: doc.objectKey,
            sha256Hash: doc.sha256Hash!,
            sizeBytes: doc.sizeBytes,
            contentType: "application/pdf",
          })
          .onConflictDoNothing();
      }

      const [updatedEnv] = await tx
        .update(envelopes)
        .set({
          status: "pending",
          sentAt: now,
          updatedAt: now,
        })
        .where(and(eq(envelopes.tenantId, actor.tenantId), eq(envelopes.id, envelopeId)))
        .returning();

      // Gera tokens e enfileira convites (todos em parallel; apenas o 1º em sequential)
      const signersToInvite =
        env.signingOrder === "parallel" ? envSigners : envSigners.slice(0, 1);

      for (const s of signersToInvite) {
        const rawToken = generateOpaqueToken(32);
        const tokenHash = sha256Hex(rawToken);

        await tx
          .update(signers)
          .set({
            status: "invited",
            accessTokenHash: tokenHash,
            tokenExpiresAt: defaultExpiry,
            invitedAt: now,
            updatedAt: now,
          })
          .where(and(eq(signers.tenantId, actor.tenantId), eq(signers.id, s.id)));

        await enqueueOutboxEvent(tx, {
          tenantId: actor.tenantId,
          aggregateType: "signer",
          aggregateId: s.id,
          eventType: "signer.invite_requested",
          payload: {
            envelope_id: envelopeId,
            envelope_title: env.title,
            signer_id: s.id,
            signer_name: s.name,
            signer_email: s.emailNormalized,
            expires_at: defaultExpiry.toISOString(),
          },
          ephemeralSecret: {
            plaintext: rawToken,
            deliveryIdempotencyKey: `invite:${envelopeId}:${s.id}:${now.getTime()}`,
            expiresAt: defaultExpiry,
          },
        });
      }

      await appendAuditEvent(tx, {
        tenantId: actor.tenantId,
        envelopeId,
        eventType: "envelope.sent",
        actorType: actor.actorType,
        actorId: actor.userId ?? actor.apiKeyId ?? null,
        metadata: {
          documents_count: envDocs.length,
          signers_count: envSigners.length,
          invited_count: signersToInvite.length,
          signing_order: env.signingOrder,
        },
      });

      await enqueueOutboxEvent(tx, {
        tenantId: actor.tenantId,
        aggregateType: "envelope",
        aggregateId: envelopeId,
        eventType: "webhook.dispatch",
        payload: {
          webhook_event: "envelope.sent",
          envelope_id: envelopeId,
          status: "pending",
        },
      });

      return {
        ...serializeEnvelope(updatedEnv!),
        invited_signers: signersToInvite.length,
      };
    }),
  );
}

export async function cancelEnvelope(
  db: Database,
  actor: EnvelopeActor,
  envelopeId: string,
  idempotencyKey: string,
  reason?: string,
) {
  assertCanCancelEnvelope(actor);
  const route = `POST:/api/v1/envelopes/${envelopeId}/cancel`;
  const requestHash = computeIdempotencyHash({ envelopeId, reason: reason ?? null });

  return withTenantTransaction(db, actor.tenantId, async (tx) =>
    runIdempotent(tx, actor.tenantId, route, idempotencyKey, requestHash, 200, async () => {
      const env = await loadEnvelopeForWrite(tx, actor, envelopeId, false);
      if (!["draft", "pending", "partially_signed"].includes(env.status)) {
        throw new AuthDomainError(
          409,
          "STATE_CONFLICT",
          `Envelope em estado ${env.status} não pode ser cancelado.`,
        );
      }

      const now = new Date();
      const [updated] = await tx
        .update(envelopes)
        .set({
          status: "cancelled",
          cancelledAt: now,
          updatedAt: now,
        })
        .where(and(eq(envelopes.tenantId, actor.tenantId), eq(envelopes.id, envelopeId)))
        .returning();

      // Revoga tokens ativos de signatários não concluídos
      await tx
        .update(signers)
        .set({
          accessTokenHash: null,
          tokenExpiresAt: null,
          updatedAt: now,
        })
        .where(and(eq(signers.tenantId, actor.tenantId), eq(signers.envelopeId, envelopeId)));

      await appendAuditEvent(tx, {
        tenantId: actor.tenantId,
        envelopeId,
        eventType: "envelope.cancelled",
        actorType: actor.actorType,
        actorId: actor.userId ?? actor.apiKeyId ?? null,
        metadata: { previous_status: env.status, reason: reason ?? null },
      });

      await enqueueOutboxEvent(tx, {
        tenantId: actor.tenantId,
        aggregateType: "envelope",
        aggregateId: envelopeId,
        eventType: "webhook.dispatch",
        payload: {
          webhook_event: "envelope.cancelled",
          envelope_id: envelopeId,
          status: "cancelled",
        },
      });

      return serializeEnvelope(updated!);
    }),
  );
}

export async function getEnvelopeAudit(db: Database, actor: EnvelopeActor, envelopeId: string) {
  return withTenantTransaction(db, actor.tenantId, async (tx) => {
    const [env] = await tx
      .select()
      .from(envelopes)
      .where(and(eq(envelopes.tenantId, actor.tenantId), eq(envelopes.id, envelopeId)))
      .limit(1);

    if (!env) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Envelope não encontrado.");
    }
    assertEnvelopeReadAccess(actor, env);

    const events = await tx
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.tenantId, actor.tenantId), eq(auditEvents.envelopeId, envelopeId)))
      .orderBy(asc(auditEvents.occurredAt), asc(auditEvents.id));

    return {
      envelope_id: envelopeId,
      events: events.map((e) => ({
        id: e.id,
        event_type: e.eventType,
        occurred_at: e.occurredAt.toISOString(),
        actor_type: e.actorType,
        actor_id: e.actorId,
        signer_id: e.signerId,
        metadata: e.metadataJson,
        previous_event_hash: e.previousEventHash,
        event_hash: e.eventHash,
      })),
    };
  });
}
