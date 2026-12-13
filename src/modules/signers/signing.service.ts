import crypto from "node:crypto";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { generateOpaqueToken, sha256Hex } from "@/infrastructure/crypto";
import {
  type Database,
  documents,
  envelopes,
  idempotencyKeys,
  signatureFields,
  signerAuthentications,
  signers,
  withTenantTransaction,
} from "@/infrastructure/database";
import { enqueueOutboxEvent } from "@/infrastructure/outbox";
import { appendAuditEvent } from "@/modules/audit";
import { AuthDomainError } from "@/modules/auth";
import { consumeLoginAttempt } from "@/modules/auth/rate-limit.service";

export const CURRENT_CONSENT_VERSION = "v1.0-assinatura-eletronica-simples";
export const CURRENT_CONSENT_TEXT =
  "Declaro que li e concordo com o conteúdo do(s) documento(s) deste envelope e manifesto livremente minha vontade de assiná-lo(s) por meio de assinatura eletrônica simples (art. 4º, I, da Lei nº 14.063/2020), mediante confirmação de controle do meu e-mail via código OTP de uso único. Estou ciente de que este processo não constitui assinatura eletrônica avançada nem qualificada ICP-Brasil.";

export interface ResolvedSignerToken {
  signerId: string;
  envelopeId: string;
  tenantId: string;
  status: string;
  tokenExpiresAt: Date | null;
}

export async function resolveSignerByRawToken(
  db: Database,
  rawToken: string,
): Promise<ResolvedSignerToken> {
  const trimmed = rawToken.trim();
  if (!trimmed || trimmed.length < 16 || trimmed.length > 256) {
    throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Link de assinatura inválido ou expirado.");
  }

  const tokenHash = sha256Hex(trimmed);
  const res = await db.execute(sql`
    SELECT signer_id, envelope_id, tenant_id, status, token_expires_at
    FROM public.signing_lookup_signer_by_token_hash(${tokenHash})
  `);

  const row = res.rows[0] as
    | {
        signer_id: string;
        envelope_id: string;
        tenant_id: string;
        status: string;
        token_expires_at: string | null;
      }
    | undefined;

  if (!row) {
    throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Link de assinatura inválido ou expirado.");
  }

  return {
    signerId: row.signer_id,
    envelopeId: row.envelope_id,
    tenantId: row.tenant_id,
    status: row.status,
    tokenExpiresAt: row.token_expires_at ? new Date(row.token_expires_at) : null,
  };
}

function assertTokenNotExpired(resolved: ResolvedSignerToken): void {
  if (resolved.tokenExpiresAt && resolved.tokenExpiresAt.getTime() <= Date.now()) {
    throw new AuthDomainError(409, "STATE_CONFLICT", "Link de assinatura expirado.");
  }
}

export async function getPublicSigningSession(db: Database, rawToken: string) {
  const resolved = await resolveSignerByRawToken(db, rawToken);

  return withTenantTransaction(db, resolved.tenantId, async (tx) => {
    const [env] = await tx
      .select()
      .from(envelopes)
      .where(and(eq(envelopes.tenantId, resolved.tenantId), eq(envelopes.id, resolved.envelopeId)))
      .limit(1);

    const [signer] = await tx
      .select()
      .from(signers)
      .where(and(eq(signers.tenantId, resolved.tenantId), eq(signers.id, resolved.signerId)))
      .limit(1);

    if (!env || !signer) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Link de assinatura inválido ou expirado.");
    }

    const isExpired =
      (resolved.tokenExpiresAt !== null && resolved.tokenExpiresAt.getTime() <= Date.now()) ||
      (env.expiresAt !== null && env.expiresAt.getTime() <= Date.now());

    const [envDocs, envFields, allSigners] = await Promise.all([
      tx
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.tenantId, resolved.tenantId),
            eq(documents.envelopeId, resolved.envelopeId),
            isNull(documents.deletedAt),
          ),
        )
        .orderBy(asc(documents.createdAt)),
      tx
        .select()
        .from(signatureFields)
        .where(
          and(
            eq(signatureFields.tenantId, resolved.tenantId),
            eq(signatureFields.envelopeId, resolved.envelopeId),
            eq(signatureFields.signerId, resolved.signerId),
          ),
        )
        .orderBy(asc(signatureFields.pageNumber)),
      tx
        .select({
          id: signers.id,
          orderIndex: signers.orderIndex,
          status: signers.status,
        })
        .from(signers)
        .where(and(eq(signers.tenantId, resolved.tenantId), eq(signers.envelopeId, resolved.envelopeId)))
        .orderBy(asc(signers.orderIndex)),
    ]);

    const priorUnsigned =
      env.signingOrder === "sequential"
        ? allSigners.some((s) => s.orderIndex < signer.orderIndex && s.status !== "signed")
        : false;

    const envelopeActionable = env.status === "pending" || env.status === "partially_signed";

    return {
      envelope: {
        id: env.id,
        title: env.title,
        status: env.status,
        signing_order: env.signingOrder,
        expires_at: env.expiresAt?.toISOString() ?? null,
      },
      signer: {
        id: signer.id,
        name: signer.name,
        order: signer.orderIndex,
        status: signer.status,
        auth_method: signer.authMethod,
        viewed_at: signer.viewedAt?.toISOString() ?? null,
        authenticated_at: signer.authenticatedAt?.toISOString() ?? null,
        signed_at: signer.signedAt?.toISOString() ?? null,
        rejected_at: signer.rejectedAt?.toISOString() ?? null,
      },
      can_sign_now: !isExpired && envelopeActionable && !priorUnsigned && signer.status !== "signed" && signer.status !== "rejected",
      is_expired: isExpired,
      signature_classification: "assinatura_eletronica_simples",
      consent: {
        version: CURRENT_CONSENT_VERSION,
        text: CURRENT_CONSENT_TEXT,
      },
      documents: envDocs.map((d) => ({
        id: d.id,
        original_filename: d.originalFilename,
        size_bytes: d.sizeBytes,
        sha256_hash: d.sha256Hash,
      })),
      fields: envFields.map((f) => ({
        id: f.id,
        document_id: f.documentId,
        field_type: f.fieldType,
        page_number: f.pageNumber,
        position_x: f.positionX,
        position_y: f.positionY,
        width: f.width,
        height: f.height,
        required: f.required,
      })),
    };
  });
}

export async function recordSigningView(
  db: Database,
  rawToken: string,
  ctx: { ipAddress?: string | null; userAgent?: string | null } = {},
) {
  const resolved = await resolveSignerByRawToken(db, rawToken);
  assertTokenNotExpired(resolved);

  return withTenantTransaction(db, resolved.tenantId, async (tx) => {
    const [signer] = await tx
      .select()
      .from(signers)
      .where(and(eq(signers.tenantId, resolved.tenantId), eq(signers.id, resolved.signerId)))
      .for("update")
      .limit(1);

    if (!signer) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Signatário não encontrado.");
    }

    const now = new Date();
    if (!signer.viewedAt) {
      await tx
        .update(signers)
        .set({
          viewedAt: now,
          status: signer.status === "invited" ? "viewed" : signer.status,
          updatedAt: now,
        })
        .where(and(eq(signers.tenantId, resolved.tenantId), eq(signers.id, resolved.signerId)));

      await appendAuditEvent(tx, {
        tenantId: resolved.tenantId,
        envelopeId: resolved.envelopeId,
        signerId: resolved.signerId,
        eventType: "envelope.viewed",
        actorType: "signer",
        actorId: resolved.signerId,
        metadata: {
          ip_address: ctx.ipAddress ?? null,
          user_agent: ctx.userAgent ?? null,
        },
      });

      await enqueueOutboxEvent(tx, {
        tenantId: resolved.tenantId,
        aggregateType: "envelope",
        aggregateId: resolved.envelopeId,
        eventType: "webhook.dispatch",
        payload: {
          webhook_event: "envelope.viewed",
          envelope_id: resolved.envelopeId,
          signer_id: resolved.signerId,
        },
      });
    }

    return { viewed: true, viewed_at: (signer.viewedAt ?? now).toISOString() };
  });
}

export async function requestSigningOtp(
  db: Database,
  rawToken: string,
  idempotencyKey: string,
  ctx: { ipAddress?: string | null } = {},
) {
  const key = idempotencyKey.trim();
  if (!key || key.length > 255) {
    throw new AuthDomainError(400, "VALIDATION_ERROR", "Cabeçalho Idempotency-Key obrigatório.");
  }

  const resolved = await resolveSignerByRawToken(db, rawToken);
  assertTokenNotExpired(resolved);

  // Rate limit por signatário + IP + tenant
  const rlKey = sha256Hex(`otp-req:${resolved.tenantId}:${resolved.signerId}:${ctx.ipAddress ?? "unknown"}`);
  const rl = await consumeLoginAttempt(db, rlKey);
  if (!rl.allowed) {
    throw new AuthDomainError(429, "RATE_LIMITED", "Muitas solicitações de código. Aguarde alguns minutos.");
  }

  const route = `POST:/api/v1/signing/${resolved.signerId}/otp`;
  const requestHash = sha256Hex(JSON.stringify({ signerId: resolved.signerId, action: "otp" }));

  return withTenantTransaction(db, resolved.tenantId, async (tx) => {
    const existing = await tx
      .select()
      .from(idempotencyKeys)
      .where(
        and(
          eq(idempotencyKeys.tenantId, resolved.tenantId),
          eq(idempotencyKeys.route, route),
          eq(idempotencyKeys.idempotencyKey, key),
        ),
      )
      .limit(1);

    if (existing[0]) {
      if (existing[0].requestHash !== requestHash) {
        throw new AuthDomainError(409, "IDEMPOTENCY_CONFLICT", "Idempotency-Key incompatível.");
      }
      return { status: existing[0].responseStatus, body: existing[0].responseBodyJson };
    }

    const [env] = await tx
      .select()
      .from(envelopes)
      .where(and(eq(envelopes.tenantId, resolved.tenantId), eq(envelopes.id, resolved.envelopeId)))
      .limit(1);
    const [signer] = await tx
      .select()
      .from(signers)
      .where(and(eq(signers.tenantId, resolved.tenantId), eq(signers.id, resolved.signerId)))
      .limit(1);

    if (!env || !signer) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Link de assinatura inválido.");
    }
    if (env.status !== "pending" && env.status !== "partially_signed") {
      throw new AuthDomainError(409, "STATE_CONFLICT", "Envelope não está aberto para assinatura.");
    }
    if (env.expiresAt && env.expiresAt.getTime() <= Date.now()) {
      throw new AuthDomainError(409, "STATE_CONFLICT", "Envelope expirado.");
    }
    if (signer.status === "signed" || signer.status === "rejected") {
      throw new AuthDomainError(409, "STATE_CONFLICT", "Signatário já finalizou sua manifestação.");
    }

    const otpCode = String(crypto.randomInt(100_000, 999_999));
    const challengeHash = sha256Hex(`${signer.id}:${otpCode}`);
    const expiresMinutes = 10;
    const expiresAt = new Date(Date.now() + expiresMinutes * 60_000);

    const [challenge] = await tx
      .insert(signerAuthentications)
      .values({
        tenantId: resolved.tenantId,
        envelopeId: resolved.envelopeId,
        signerId: resolved.signerId,
        method: "email_otp",
        challengeHash,
        expiresAt,
        maxAttempts: 5,
      })
      .returning({ id: signerAuthentications.id });

    await enqueueOutboxEvent(tx, {
      tenantId: resolved.tenantId,
      aggregateType: "signer",
      aggregateId: resolved.signerId,
      eventType: "signer.otp_requested",
      payload: {
        envelope_id: env.id,
        envelope_title: env.title,
        signer_id: signer.id,
        signer_name: signer.name,
        signer_email: signer.emailNormalized,
        challenge_id: challenge!.id,
        expires_minutes: expiresMinutes,
      },
      ephemeralSecret: {
        plaintext: otpCode,
        deliveryIdempotencyKey: `otp:${challenge!.id}`,
        expiresAt,
      },
    });

    const body = {
      sent: true,
      expires_at: expiresAt.toISOString(),
      channel: "email_otp",
    };

    await tx.execute(sql`
      INSERT INTO public.idempotency_keys (
        tenant_id, route, idempotency_key, request_hash, response_status, response_body_json
      )
      VALUES (${resolved.tenantId}, ${route}, ${key}, ${requestHash}, 200, ${JSON.stringify(body)}::jsonb)
      ON CONFLICT (tenant_id, route, idempotency_key) DO NOTHING
    `);

    return { status: 200, body };
  });
}

export async function authenticateSigningOtp(
  db: Database,
  rawToken: string,
  otpCode: string,
  ctx: { ipAddress?: string | null; userAgent?: string | null } = {},
) {
  const resolved = await resolveSignerByRawToken(db, rawToken);
  assertTokenNotExpired(resolved);

  const rlKey = sha256Hex(`otp-auth:${resolved.tenantId}:${resolved.signerId}:${ctx.ipAddress ?? "unknown"}`);
  const rl = await consumeLoginAttempt(db, rlKey);
  if (!rl.allowed) {
    throw new AuthDomainError(429, "RATE_LIMITED", "Muitas tentativas inválidas. Aguarde alguns minutos.");
  }

  const candidateHash = sha256Hex(`${resolved.signerId}:${otpCode.trim()}`);

  return withTenantTransaction(db, resolved.tenantId, async (tx) => {
    const [env] = await tx
      .select({ status: envelopes.status, expiresAt: envelopes.expiresAt })
      .from(envelopes)
      .where(and(eq(envelopes.tenantId, resolved.tenantId), eq(envelopes.id, resolved.envelopeId)))
      .limit(1);

    if (!env || (env.status !== "pending" && env.status !== "partially_signed")) {
      throw new AuthDomainError(409, "STATE_CONFLICT", "Envelope não está aberto para assinatura.");
    }
    if (env.expiresAt && env.expiresAt.getTime() <= Date.now()) {
      throw new AuthDomainError(409, "STATE_CONFLICT", "Envelope expirado.");
    }

    const challenges = await tx
      .select()
      .from(signerAuthentications)
      .where(
        and(
          eq(signerAuthentications.tenantId, resolved.tenantId),
          eq(signerAuthentications.envelopeId, resolved.envelopeId),
          eq(signerAuthentications.signerId, resolved.signerId),
          isNull(signerAuthentications.consumedAt),
        ),
      )
      .orderBy(desc(signerAuthentications.createdAt))
      .for("update")
      .limit(1);

    const latest = challenges[0];
    if (!latest || latest.expiresAt.getTime() <= Date.now() || latest.attempts >= latest.maxAttempts) {
      throw new AuthDomainError(401, "UNAUTHENTICATED", "Código de verificação inválido ou expirado.");
    }

    const expectedBuf = Buffer.from(latest.challengeHash, "hex");
    const providedBuf = Buffer.from(candidateHash, "hex");
    const matches =
      expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf);

    if (!matches) {
      await tx
        .update(signerAuthentications)
        .set({ attempts: latest.attempts + 1 })
        .where(and(eq(signerAuthentications.tenantId, resolved.tenantId), eq(signerAuthentications.id, latest.id)));

      throw new AuthDomainError(401, "UNAUTHENTICATED", "Código de verificação inválido ou expirado.");
    }

    const now = new Date();
    await tx
      .update(signerAuthentications)
      .set({
        attempts: latest.attempts + 1,
        consumedAt: now,
      })
      .where(and(eq(signerAuthentications.tenantId, resolved.tenantId), eq(signerAuthentications.id, latest.id)));

    await tx
      .update(signers)
      .set({
        status: "authenticated",
        authenticatedAt: now,
        updatedAt: now,
      })
      .where(and(eq(signers.tenantId, resolved.tenantId), eq(signers.id, resolved.signerId)));

    await appendAuditEvent(tx, {
      tenantId: resolved.tenantId,
      envelopeId: resolved.envelopeId,
      signerId: resolved.signerId,
      eventType: "signer.authenticated",
      actorType: "signer",
      actorId: resolved.signerId,
      metadata: {
        method: "email_otp",
        challenge_id: latest.id,
        ip_address: ctx.ipAddress ?? null,
        user_agent: ctx.userAgent ?? null,
      },
    });

    await enqueueOutboxEvent(tx, {
      tenantId: resolved.tenantId,
      aggregateType: "signer",
      aggregateId: resolved.signerId,
      eventType: "webhook.dispatch",
      payload: {
        webhook_event: "signer.authenticated",
        envelope_id: resolved.envelopeId,
        signer_id: resolved.signerId,
      },
    });

    return { authenticated: true, authenticated_at: now.toISOString() };
  });
}

export async function signEnvelopeAsSigner(
  db: Database,
  rawToken: string,
  idempotencyKey: string,
  input: {
    consentAccepted: boolean;
    consentVersion: string;
    ipAddress?: string | null;
    userAgent?: string | null;
  },
) {
  const key = idempotencyKey.trim();
  if (!key || key.length > 255) {
    throw new AuthDomainError(400, "VALIDATION_ERROR", "Cabeçalho Idempotency-Key obrigatório.");
  }
  if (!input.consentAccepted || input.consentVersion !== CURRENT_CONSENT_VERSION) {
    throw new AuthDomainError(
      400,
      "VALIDATION_ERROR",
      "Aceite explícito da versão vigente do termo de consentimento é obrigatório.",
    );
  }

  const resolved = await resolveSignerByRawToken(db, rawToken);
  assertTokenNotExpired(resolved);

  const route = `POST:/api/v1/signing/${resolved.signerId}/sign`;
  const requestHash = sha256Hex(
    JSON.stringify({
      signerId: resolved.signerId,
      consentAccepted: input.consentAccepted,
      consentVersion: input.consentVersion,
    }),
  );

  return withTenantTransaction(db, resolved.tenantId, async (tx) => {
    const findKey = async () => {
      const rows = await tx
        .select()
        .from(idempotencyKeys)
        .where(
          and(
            eq(idempotencyKeys.tenantId, resolved.tenantId),
            eq(idempotencyKeys.route, route),
            eq(idempotencyKeys.idempotencyKey, key),
          ),
        )
        .limit(1);
      return rows[0] ?? null;
    };

    const fast = await findKey();
    if (fast) {
      if (fast.requestHash !== requestHash) {
        throw new AuthDomainError(409, "IDEMPOTENCY_CONFLICT", "Idempotency-Key incompatível.");
      }
      return { status: fast.responseStatus, body: fast.responseBodyJson, replayed: true };
    }

    // Lock do envelope (serializa assinaturas concorrentes e ordem sequencial)
    const [env] = await tx
      .select()
      .from(envelopes)
      .where(and(eq(envelopes.tenantId, resolved.tenantId), eq(envelopes.id, resolved.envelopeId)))
      .for("update")
      .limit(1);

    if (!env) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Envelope não encontrado.");
    }

    // Reconsulta idempotência após lock
    const postLock = await findKey();
    if (postLock) {
      if (postLock.requestHash !== requestHash) {
        throw new AuthDomainError(409, "IDEMPOTENCY_CONFLICT", "Idempotency-Key incompatível.");
      }
      return { status: postLock.responseStatus, body: postLock.responseBodyJson, replayed: true };
    }

    if (env.status !== "pending" && env.status !== "partially_signed") {
      throw new AuthDomainError(409, "STATE_CONFLICT", "Envelope não está aberto para assinatura.");
    }
    if (env.expiresAt && env.expiresAt.getTime() <= Date.now()) {
      throw new AuthDomainError(409, "STATE_CONFLICT", "Envelope expirado.");
    }
    if (env.expiresAt && env.expiresAt.getTime() <= Date.now()) {
      throw new AuthDomainError(409, "STATE_CONFLICT", "Envelope expirado.");
    }

    const allSigners = await tx
      .select()
      .from(signers)
      .where(and(eq(signers.tenantId, resolved.tenantId), eq(signers.envelopeId, resolved.envelopeId)))
      .orderBy(asc(signers.orderIndex));

    const current = allSigners.find((s) => s.id === resolved.signerId);
    if (!current) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Signatário não encontrado.");
    }

    if (current.status !== "authenticated") {
      throw new AuthDomainError(
        409,
        "STATE_CONFLICT",
        "Signatário precisa concluir autenticação OTP válida antes de assinar.",
      );
    }

    if (env.signingOrder === "sequential") {
      const priorUnsigned = allSigners.some(
        (s) => s.orderIndex < current.orderIndex && s.status !== "signed",
      );
      if (priorUnsigned) {
        throw new AuthDomainError(
          409,
          "STATE_CONFLICT",
          "Aguardando conclusão dos signatários anteriores na ordem sequencial.",
        );
      }
    }

    const now = new Date();
    const updatedSigner = await tx
      .update(signers)
      .set({
        status: "signed",
        signedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(signers.tenantId, resolved.tenantId),
          eq(signers.id, resolved.signerId),
          eq(signers.status, "authenticated"),
        ),
      )
      .returning({ id: signers.id });

    if (updatedSigner.length === 0) {
      throw new AuthDomainError(409, "STATE_CONFLICT", "Assinatura já processada ou estado incompatível.");
    }

    await appendAuditEvent(tx, {
      tenantId: resolved.tenantId,
      envelopeId: resolved.envelopeId,
      signerId: resolved.signerId,
      eventType: "signer.signed",
      actorType: "signer",
      actorId: resolved.signerId,
      metadata: {
        consent_version: CURRENT_CONSENT_VERSION,
        consent_text: CURRENT_CONSENT_TEXT,
        signature_classification: "assinatura_eletronica_simples",
        ip_address: input.ipAddress ?? null,
        user_agent: input.userAgent ?? null,
      },
    });

    const remainingSigners = allSigners.filter(
      (s) => s.id !== resolved.signerId && s.status !== "signed",
    );

    let nextEnvelopeStatus: "partially_signed" | "finalizing" = "partially_signed";

    if (remainingSigners.length === 0) {
      nextEnvelopeStatus = "finalizing";
      await tx
        .update(envelopes)
        .set({ status: "finalizing", updatedAt: now })
        .where(and(eq(envelopes.tenantId, resolved.tenantId), eq(envelopes.id, resolved.envelopeId)));

      await enqueueOutboxEvent(tx, {
        tenantId: resolved.tenantId,
        aggregateType: "envelope",
        aggregateId: resolved.envelopeId,
        eventType: "envelope.finalize_requested",
        payload: {
          envelope_id: resolved.envelopeId,
        },
      });
    } else {
      await tx
        .update(envelopes)
        .set({ status: "partially_signed", updatedAt: now })
        .where(and(eq(envelopes.tenantId, resolved.tenantId), eq(envelopes.id, resolved.envelopeId)));

      // Em ordem sequencial, convida o próximo signatário pendente
      if (env.signingOrder === "sequential") {
        const nextSigner = remainingSigners[0];
        if (nextSigner && nextSigner.status === "pending") {
          const rawNextToken = generateOpaqueToken(32);
          const nextHash = sha256Hex(rawNextToken);
          const tokenExpiry = env.expiresAt ?? new Date(now.getTime() + 14 * 24 * 3600_000);

          await tx
            .update(signers)
            .set({
              status: "invited",
              accessTokenHash: nextHash,
              tokenExpiresAt: tokenExpiry,
              invitedAt: now,
              updatedAt: now,
            })
            .where(and(eq(signers.tenantId, resolved.tenantId), eq(signers.id, nextSigner.id)));

          await enqueueOutboxEvent(tx, {
            tenantId: resolved.tenantId,
            aggregateType: "signer",
            aggregateId: nextSigner.id,
            eventType: "signer.invite_requested",
            payload: {
              envelope_id: env.id,
              envelope_title: env.title,
              signer_id: nextSigner.id,
              signer_name: nextSigner.name,
              signer_email: nextSigner.emailNormalized,
              expires_at: tokenExpiry.toISOString(),
            },
            ephemeralSecret: {
              plaintext: rawNextToken,
              deliveryIdempotencyKey: `invite:${env.id}:${nextSigner.id}:${now.getTime()}`,
              expiresAt: tokenExpiry,
            },
          });
        }
      }

      await enqueueOutboxEvent(tx, {
        tenantId: resolved.tenantId,
        aggregateType: "envelope",
        aggregateId: resolved.envelopeId,
        eventType: "webhook.dispatch",
        payload: {
          webhook_event: "envelope.partially_signed",
          envelope_id: resolved.envelopeId,
          signer_id: resolved.signerId,
        },
      });
    }

    await enqueueOutboxEvent(tx, {
      tenantId: resolved.tenantId,
      aggregateType: "signer",
      aggregateId: resolved.signerId,
      eventType: "webhook.dispatch",
      payload: {
        webhook_event: "signer.signed",
        envelope_id: resolved.envelopeId,
        signer_id: resolved.signerId,
      },
    });

    const body = {
      signed: true,
      signed_at: now.toISOString(),
      envelope_status: nextEnvelopeStatus,
    };

    await tx.execute(sql`
      INSERT INTO public.idempotency_keys (
        tenant_id, route, idempotency_key, request_hash, response_status, response_body_json
      )
      VALUES (${resolved.tenantId}, ${route}, ${key}, ${requestHash}, 200, ${JSON.stringify(body)}::jsonb)
      ON CONFLICT (tenant_id, route, idempotency_key) DO NOTHING
    `);

    return { status: 200, body, replayed: false };
  });
}

export async function rejectEnvelopeAsSigner(
  db: Database,
  rawToken: string,
  idempotencyKey: string,
  input: { reason: string; ipAddress?: string | null; userAgent?: string | null },
) {
  const key = idempotencyKey.trim();
  if (!key || key.length > 255) {
    throw new AuthDomainError(400, "VALIDATION_ERROR", "Cabeçalho Idempotency-Key obrigatório.");
  }

  const resolved = await resolveSignerByRawToken(db, rawToken);
  assertTokenNotExpired(resolved);

  const route = `POST:/api/v1/signing/${resolved.signerId}/reject`;
  const requestHash = sha256Hex(JSON.stringify({ signerId: resolved.signerId, reason: input.reason }));

  return withTenantTransaction(db, resolved.tenantId, async (tx) => {
    const existing = await tx
      .select()
      .from(idempotencyKeys)
      .where(
        and(
          eq(idempotencyKeys.tenantId, resolved.tenantId),
          eq(idempotencyKeys.route, route),
          eq(idempotencyKeys.idempotencyKey, key),
        ),
      )
      .limit(1);

    if (existing[0]) {
      if (existing[0].requestHash !== requestHash) {
        throw new AuthDomainError(409, "IDEMPOTENCY_CONFLICT", "Idempotency-Key incompatível.");
      }
      return { status: existing[0].responseStatus, body: existing[0].responseBodyJson, replayed: true };
    }

    const [env] = await tx
      .select()
      .from(envelopes)
      .where(and(eq(envelopes.tenantId, resolved.tenantId), eq(envelopes.id, resolved.envelopeId)))
      .for("update")
      .limit(1);

    if (!env || (env.status !== "pending" && env.status !== "partially_signed")) {
      throw new AuthDomainError(409, "STATE_CONFLICT", "Envelope não pode ser recusado neste estado.");
    }
    if (env.expiresAt && env.expiresAt.getTime() <= Date.now()) {
      throw new AuthDomainError(409, "STATE_CONFLICT", "Envelope expirado.");
    }

    const now = new Date();
    await tx
      .update(signers)
      .set({ status: "rejected", rejectedAt: now, updatedAt: now })
      .where(and(eq(signers.tenantId, resolved.tenantId), eq(signers.id, resolved.signerId)));

    await tx
      .update(envelopes)
      .set({ status: "rejected", rejectedAt: now, updatedAt: now })
      .where(and(eq(envelopes.tenantId, resolved.tenantId), eq(envelopes.id, resolved.envelopeId)));

    await appendAuditEvent(tx, {
      tenantId: resolved.tenantId,
      envelopeId: resolved.envelopeId,
      signerId: resolved.signerId,
      eventType: "signer.rejected",
      actorType: "signer",
      actorId: resolved.signerId,
      metadata: {
        reason: input.reason.slice(0, 500),
        ip_address: input.ipAddress ?? null,
        user_agent: input.userAgent ?? null,
      },
    });

    await enqueueOutboxEvent(tx, {
      tenantId: resolved.tenantId,
      aggregateType: "signer",
      aggregateId: resolved.signerId,
      eventType: "webhook.dispatch",
      payload: {
        webhook_event: "signer.rejected",
        envelope_id: resolved.envelopeId,
        signer_id: resolved.signerId,
      },
    });

    const body = { rejected: true, rejected_at: now.toISOString(), envelope_status: "rejected" };
    await tx.execute(sql`
      INSERT INTO public.idempotency_keys (
        tenant_id, route, idempotency_key, request_hash, response_status, response_body_json
      )
      VALUES (${resolved.tenantId}, ${route}, ${key}, ${requestHash}, 200, ${JSON.stringify(body)}::jsonb)
      ON CONFLICT (tenant_id, route, idempotency_key) DO NOTHING
    `);

    return { status: 200, body, replayed: false };
  });
}
