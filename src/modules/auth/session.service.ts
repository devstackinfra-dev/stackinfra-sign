import { and, eq, isNull, sql } from "drizzle-orm";
import { generateOpaqueToken, sha256Hex } from "@/infrastructure/crypto";
import { type Database, type DatabaseTransaction, sessions } from "@/infrastructure/database";

const DEFAULT_SESSION_TTL_HOURS = 24 * 7; // 7 dias

export function getSessionTtlMs(): number {
  const rawHours = Number(process.env.SESSION_TTL_HOURS ?? DEFAULT_SESSION_TTL_HOURS);
  const hours = Number.isFinite(rawHours) && rawHours > 0 ? rawHours : DEFAULT_SESSION_TTL_HOURS;
  return hours * 60 * 60 * 1000;
}

export interface SessionLookupResult {
  sessionId: string;
  tenantId: string;
  userId: string;
  expiresAt: Date;
  revokedAt: Date | null;
}

export async function createSessionInTx(
  tx: DatabaseTransaction,
  input: {
    tenantId: string;
    userId: string;
    ipAddress?: string | null;
    userAgent?: string | null;
  },
) {
  const rawToken = generateOpaqueToken(32);
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + getSessionTtlMs());

  const [session] = await tx
    .insert(sessions)
    .values({
      tenantId: input.tenantId,
      userId: input.userId,
      tokenHash,
      expiresAt,
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ?? null,
    })
    .returning({
      id: sessions.id,
      tenantId: sessions.tenantId,
      userId: sessions.userId,
      expiresAt: sessions.expiresAt,
    });

  return { session: session!, rawToken };
}

/**
 * Consulta controlada pré-contexto via função SECURITY DEFINER (`stacksign_auth_lookup`).
 * Retorna somente metadados mínimos da sessão; retorna null para tokens inválidos,
 * revogados ou expirados.
 */
export async function lookupActiveSessionByRawToken(
  db: Database,
  rawToken: string,
): Promise<SessionLookupResult | null> {
  if (!rawToken || rawToken.length < 16) return null;

  const tokenHash = sha256Hex(rawToken);
  const res = await db.execute<{
    session_id: string;
    tenant_id: string;
    user_id: string;
    expires_at: Date | string;
    revoked_at: Date | string | null;
  }>(sql`
    SELECT session_id, tenant_id, user_id, expires_at, revoked_at
    FROM public.auth_lookup_session_by_token_hash(${tokenHash})
  `);

  const row = res.rows[0];
  if (!row) return null;

  const expiresAt = new Date(row.expires_at);
  const revokedAt = row.revoked_at ? new Date(row.revoked_at) : null;

  if (revokedAt !== null || expiresAt.getTime() <= Date.now()) {
    return null;
  }

  return {
    sessionId: row.session_id,
    tenantId: row.tenant_id,
    userId: row.user_id,
    expiresAt,
    revokedAt,
  };
}

export async function revokeSessionInTx(
  tx: DatabaseTransaction,
  sessionId: string,
): Promise<boolean> {
  const updated = await tx
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)))
    .returning({ id: sessions.id });

  return updated.length > 0;
}
