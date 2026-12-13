import crypto from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { generateOpaqueToken, sha256Hex } from "@/infrastructure/crypto";
import { apiKeys, authRateLimits, type Database, withTenantTransaction } from "@/infrastructure/database";
import { appendAuditEvent } from "@/modules/audit";
import { AuthDomainError, clearRateLimit, consumeLoginAttempt, type PublicAuthIdentity } from "@/modules/auth";
import { assertPermission } from "@/modules/members";
import type { ApiKeyScope, CreateApiKeyInput } from "./schemas";

const API_KEY_PATTERN = /^stk_[a-f0-9]{8}_[A-Za-z0-9_-]{32,}$/;

export interface PublicApiKeyItem {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface AuthenticatedApiKeyContext {
  apiKeyId: string;
  tenantId: string;
  keyPrefix: string;
  scopes: string[];
}

export async function createApiKey(
  db: Database,
  identity: PublicAuthIdentity,
  input: CreateApiKeyInput,
): Promise<{ apiKey: PublicApiKeyItem; secretKey: string }> {
  assertPermission(identity.tenant.role, "api_keys:manage");

  const prefixHex = crypto.randomBytes(4).toString("hex"); // 8 hex chars
  const secretPart = generateOpaqueToken(36);
  const keyPrefix = `stk_${prefixHex}`;
  const fullKey = `${keyPrefix}_${secretPart}`;
  const secretHash = sha256Hex(fullKey);
  const uniqueScopes = Array.from(new Set(input.scopes));
  const expiresAt = input.expiresInDays
    ? new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000)
    : null;

  return withTenantTransaction(db, identity.tenant.id, async (tx) => {
    const [created] = await tx
      .insert(apiKeys)
      .values({
        tenantId: identity.tenant.id,
        name: input.name,
        keyPrefix,
        secretHash,
        scopes: uniqueScopes,
        expiresAt,
      })
      .returning();

    await appendAuditEvent(tx, {
      tenantId: identity.tenant.id,
      eventType: "api_key.created",
      actorType: "user",
      actorId: identity.user.id,
      metadata: {
        apiKeyId: created!.id,
        keyPrefix,
        scopes: uniqueScopes,
        expiresAt: expiresAt ? expiresAt.toISOString() : null,
      },
    });

    return {
      apiKey: {
        id: created!.id,
        name: created!.name,
        keyPrefix: created!.keyPrefix,
        scopes: created!.scopes,
        lastUsedAt: null,
        expiresAt: created!.expiresAt ? created!.expiresAt.toISOString() : null,
        revokedAt: null,
        createdAt: created!.createdAt.toISOString(),
      },
      secretKey: fullKey,
    };
  });
}

export async function listApiKeys(
  db: Database,
  identity: PublicAuthIdentity,
): Promise<PublicApiKeyItem[]> {
  assertPermission(identity.tenant.role, "api_keys:read");

  return withTenantTransaction(db, identity.tenant.id, async (tx) => {
    const rows = await tx
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        scopes: apiKeys.scopes,
        lastUsedAt: apiKeys.lastUsedAt,
        expiresAt: apiKeys.expiresAt,
        revokedAt: apiKeys.revokedAt,
        createdAt: apiKeys.createdAt,
      })
      .from(apiKeys)
      .where(eq(apiKeys.tenantId, identity.tenant.id))
      .orderBy(desc(apiKeys.createdAt));

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      keyPrefix: r.keyPrefix,
      scopes: r.scopes,
      lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
      expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
      revokedAt: r.revokedAt ? r.revokedAt.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
    }));
  });
}

export async function revokeApiKey(
  db: Database,
  identity: PublicAuthIdentity,
  apiKeyId: string,
): Promise<{ id: string; revokedAt: string }> {
  assertPermission(identity.tenant.role, "api_keys:manage");

  return withTenantTransaction(db, identity.tenant.id, async (tx) => {
    const [existing] = await tx
      .select({ id: apiKeys.id, keyPrefix: apiKeys.keyPrefix })
      .from(apiKeys)
      .where(and(eq(apiKeys.id, apiKeyId), eq(apiKeys.tenantId, identity.tenant.id)))
      .limit(1);

    if (!existing) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "API Key não encontrada.");
    }

    const updated = await tx
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(apiKeys.id, apiKeyId),
          eq(apiKeys.tenantId, identity.tenant.id),
          isNull(apiKeys.revokedAt),
        ),
      )
      .returning({
        id: apiKeys.id,
        revokedAt: apiKeys.revokedAt,
      });

    if (updated.length === 0) {
      throw new AuthDomainError(409, "STATE_CONFLICT", "API Key já foi revogada.");
    }

    await appendAuditEvent(tx, {
      tenantId: identity.tenant.id,
      eventType: "api_key.revoked",
      actorType: "user",
      actorId: identity.user.id,
      metadata: {
        apiKeyId,
        keyPrefix: existing.keyPrefix,
      },
    });

    return {
      id: updated[0]!.id,
      revokedAt: updated[0]!.revokedAt!.toISOString(),
    };
  });
}

export async function authenticateApiKey(
  db: Database,
  rawKey: string,
  requiredScope?: ApiKeyScope,
  ipAddress = "unknown",
): Promise<AuthenticatedApiKeyContext> {
  const rateKey = sha256Hex(`auth:api_key:${ipAddress}`);

  // Verifica se o IP já está bloqueado por excesso de tentativas inválidas
  const [blockedRow] = await db
    .select({ blockedUntil: authRateLimits.blockedUntil })
    .from(authRateLimits)
    .where(eq(authRateLimits.keyHash, rateKey))
    .limit(1);

  if (blockedRow?.blockedUntil && blockedRow.blockedUntil.getTime() > Date.now()) {
    throw new AuthDomainError(
      429,
      "RATE_LIMITED",
      "Muitas tentativas inválidas de API Key. Aguarde antes de tentar novamente.",
    );
  }

  if (!rawKey || !API_KEY_PATTERN.test(rawKey)) {
    const status = await consumeLoginAttempt(db, rateKey);
    if (!status.allowed) {
      throw new AuthDomainError(
        429,
        "RATE_LIMITED",
        "Muitas tentativas inválidas de API Key. Aguarde antes de tentar novamente.",
      );
    }
    throw new AuthDomainError(401, "UNAUTHENTICATED", "API Key inválida.");
  }

  const secretHash = sha256Hex(rawKey);
  const res = await db.execute<{
    api_key_id: string;
    tenant_id: string;
    key_prefix: string;
    scopes: string[];
    expires_at: Date | string | null;
    revoked_at: Date | string | null;
  }>(sql`
    SELECT api_key_id, tenant_id, key_prefix, scopes, expires_at, revoked_at
    FROM public.auth_lookup_api_key_by_secret_hash(${secretHash})
  `);

  const row = res.rows[0];
  if (!row || row.revoked_at !== null) {
    const status = await consumeLoginAttempt(db, rateKey);
    if (!status.allowed) {
      throw new AuthDomainError(
        429,
        "RATE_LIMITED",
        "Muitas tentativas inválidas de API Key. Aguarde antes de tentar novamente.",
      );
    }
    throw new AuthDomainError(401, "UNAUTHENTICATED", "API Key inválida ou revogada.");
  }

  if (row.expires_at !== null && new Date(row.expires_at).getTime() <= Date.now()) {
    const status = await consumeLoginAttempt(db, rateKey);
    if (!status.allowed) {
      throw new AuthDomainError(
        429,
        "RATE_LIMITED",
        "Muitas tentativas inválidas de API Key. Aguarde antes de tentar novamente.",
      );
    }
    throw new AuthDomainError(401, "UNAUTHENTICATED", "API Key expirada.");
  }

  await clearRateLimit(db, rateKey);

  if (requiredScope && !row.scopes.includes(requiredScope)) {
    throw new AuthDomainError(403, "FORBIDDEN", "API Key não possui escopo suficiente.");
  }

  await withTenantTransaction(db, row.tenant_id, async (tx) => {
    await tx
      .update(apiKeys)
      .set({ lastUsedAt: new Date() })
      .where(and(eq(apiKeys.id, row.api_key_id), eq(apiKeys.tenantId, row.tenant_id)));
  });

  return {
    apiKeyId: row.api_key_id,
    tenantId: row.tenant_id,
    keyPrefix: row.key_prefix,
    scopes: row.scopes,
  };
}
