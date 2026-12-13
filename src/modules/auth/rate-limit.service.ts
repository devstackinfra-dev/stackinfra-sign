import { and, lt, or, isNull, sql } from "drizzle-orm";
import { sha256Hex } from "@/infrastructure/crypto";
import { authRateLimits, type Database } from "@/infrastructure/database";

const MAX_ATTEMPTS = 5;
const WINDOW_SECONDS = 15 * 60;
const BLOCK_SECONDS = 15 * 60;

export interface RateLimitStatus {
  allowed: boolean;
  attempts: number;
  blockedUntil: Date | null;
}

export function buildLoginRateLimitKey(ipAddress: string, emailNormalized: string): string {
  return sha256Hex(`auth:login:${ipAddress}:${emailNormalized}`);
}

/**
 * Incremento atômico e concorrente via UPSERT no PostgreSQL.
 * Reseta o contador se a janela anterior já expirou; caso contrário incrementa
 * e aplica bloqueio temporário ao atingir MAX_ATTEMPTS.
 */
export async function consumeLoginAttempt(
  db: Database,
  keyHash: string,
): Promise<RateLimitStatus> {
  const res = await db.execute<{
    attempts: number;
    blocked_until: Date | string | null;
  }>(sql`
    INSERT INTO auth_rate_limits (key_hash, attempts, window_started_at, blocked_until, updated_at)
    VALUES (${keyHash}, 1, now(), NULL, now())
    ON CONFLICT (key_hash) DO UPDATE
    SET
      attempts = CASE
        WHEN auth_rate_limits.blocked_until IS NOT NULL AND auth_rate_limits.blocked_until > now()
          THEN auth_rate_limits.attempts
        WHEN auth_rate_limits.window_started_at < now() - (${WINDOW_SECONDS} * interval '1 second')
          THEN 1
        ELSE auth_rate_limits.attempts + 1
      END,
      window_started_at = CASE
        WHEN auth_rate_limits.blocked_until IS NOT NULL AND auth_rate_limits.blocked_until > now()
          THEN auth_rate_limits.window_started_at
        WHEN auth_rate_limits.window_started_at < now() - (${WINDOW_SECONDS} * interval '1 second')
          THEN now()
        ELSE auth_rate_limits.window_started_at
      END,
      blocked_until = CASE
        WHEN auth_rate_limits.blocked_until IS NOT NULL AND auth_rate_limits.blocked_until > now()
          THEN auth_rate_limits.blocked_until
        WHEN (
          CASE
            WHEN auth_rate_limits.window_started_at < now() - (${WINDOW_SECONDS} * interval '1 second')
              THEN 1
            ELSE auth_rate_limits.attempts + 1
          END
        ) >= ${MAX_ATTEMPTS}
          THEN now() + (${BLOCK_SECONDS} * interval '1 second')
        ELSE NULL
      END,
      updated_at = now()
    RETURNING attempts, blocked_until;
  `);

  const row = res.rows[0];
  const blockedUntil = row?.blocked_until ? new Date(row.blocked_until) : null;
  const isBlocked = blockedUntil !== null && blockedUntil.getTime() > Date.now();

  return {
    allowed: !isBlocked,
    attempts: Number(row?.attempts ?? 1),
    blockedUntil,
  };
}

export async function clearRateLimit(db: Database, keyHash: string): Promise<void> {
  await db.delete(authRateLimits).where(sql`${authRateLimits.keyHash} = ${keyHash}`);
}

export async function cleanupExpiredRateLimits(db: Database): Promise<number> {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const now = new Date();
  const deleted = await db
    .delete(authRateLimits)
    .where(
      and(
        lt(authRateLimits.windowStartedAt, cutoff),
        or(isNull(authRateLimits.blockedUntil), lt(authRateLimits.blockedUntil, now)),
      ),
    )
    .returning({ keyHash: authRateLimits.keyHash });

  return deleted.length;
}
