import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { timingSafeEqualSecret } from "@/infrastructure/crypto";
import { type Database, users, withTenantTransaction } from "@/infrastructure/database";
import { enqueueOutboxEvent } from "@/infrastructure/outbox";
import { appendAuditEvent } from "@/modules/audit";
import { AuthDomainError } from "./auth.service";

function getVerificationSecret(): string {
  const secret = process.env.AUTH_SECRET?.trim();
  if (!secret || secret.length < 16) {
    throw new Error("AUTH_SECRET não configurada adequadamente.");
  }
  return secret;
}

export function createAccountEmailVerificationToken(userId: string, emailNormalized: string, ttlSeconds = 3600): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = Buffer.from(JSON.stringify({ uid: userId, email: emailNormalized, exp, purpose: "account_email_verify" })).toString("base64url");
  const sig = crypto.createHmac("sha256", getVerificationSecret()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyAccountEmailVerificationToken(token: string): { userId: string; emailNormalized: string } {
  const parts = token.split(".");
  if (parts.length !== 2) {
    throw new AuthDomainError(400, "VALIDATION_ERROR", "Token de verificação de e-mail inválido.");
  }
  const [payloadB64, providedSig] = parts as [string, string];
  const expectedSig = crypto.createHmac("sha256", getVerificationSecret()).update(payloadB64).digest("base64url");
  if (!timingSafeEqualSecret(providedSig, expectedSig)) {
    throw new AuthDomainError(400, "VALIDATION_ERROR", "Token de verificação de e-mail inválido.");
  }
  let parsed: { uid?: string; email?: string; exp?: number; purpose?: string };
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  } catch {
    throw new AuthDomainError(400, "VALIDATION_ERROR", "Token de verificação de e-mail corrompido.");
  }
  if (parsed.purpose !== "account_email_verify" || !parsed.uid || !parsed.email || !parsed.exp) {
    throw new AuthDomainError(400, "VALIDATION_ERROR", "Token de verificação inválido.");
  }
  if (parsed.exp < Math.floor(Date.now() / 1000)) {
    throw new AuthDomainError(409, "STATE_CONFLICT", "Token de verificação de e-mail expirado.");
  }
  return { userId: parsed.uid, emailNormalized: parsed.email };
}

export async function requestAccountEmailVerification(
  db: Database,
  input: { tenantId: string; userId: string },
): Promise<{ requested: true; alreadyVerified: boolean }> {
  const [user] = await db.select().from(users).where(eq(users.id, input.userId)).limit(1);
  if (!user) {
    throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Usuário não encontrado.");
  }
  if (user.emailVerifiedAt) {
    return { requested: true, alreadyVerified: true };
  }

  const token = createAccountEmailVerificationToken(user.id, user.emailNormalized, 3600);
  const expiresAt = new Date(Date.now() + 3600_000);

  await withTenantTransaction(db, input.tenantId, async (tx) => {
    await enqueueOutboxEvent(tx, {
      tenantId: input.tenantId,
      aggregateType: "user",
      aggregateId: user.id,
      eventType: "user.email_verification_requested",
      payload: {
        user_id: user.id,
        email: user.emailNormalized,
        name: user.name,
      },
      ephemeralSecret: {
        plaintext: token,
        deliveryIdempotencyKey: `account-verify:${user.id}:${Math.floor(Date.now() / 60_000)}`,
        expiresAt,
      },
    });

    await appendAuditEvent(tx, {
      tenantId: input.tenantId,
      eventType: "user.email_verification_requested",
      actorType: "user",
      actorId: user.id,
      metadata: { user_id: user.id },
    });
  });

  return { requested: true, alreadyVerified: false };
}

export async function confirmAccountEmailVerification(
  db: Database,
  token: string,
): Promise<{ verified: true; userId: string }> {
  const { userId, emailNormalized } = verifyAccountEmailVerificationToken(token);
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user || user.emailNormalized !== emailNormalized) {
    throw new AuthDomainError(400, "VALIDATION_ERROR", "Token de verificação inválido para esta conta.");
  }

  if (!user.emailVerifiedAt) {
    await db
      .update(users)
      .set({ emailVerifiedAt: new Date(), updatedAt: new Date() })
      .where(eq(users.id, userId));
  }

  return { verified: true, userId };
}
