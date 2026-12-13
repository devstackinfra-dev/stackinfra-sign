import crypto from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { hashPassword, verifyPassword } from "@/infrastructure/crypto";
import {
  type Database,
  tenantMembers,
  tenants,
  users,
  withTenantTransaction,
} from "@/infrastructure/database";
import { appendAuditEvent } from "@/modules/audit";
import type { ApiErrorCode } from "@/shared/errors/api-error";
import {
  buildLoginRateLimitKey,
  clearRateLimit,
  consumeLoginAttempt,
} from "./rate-limit.service";
import { buildTenantSlug, type LoginInput, normalizeEmail, type RegisterInput } from "./schemas";
import {
  createSessionInTx,
  lookupActiveSessionByRawToken,
  revokeSessionInTx,
} from "./session.service";

export class AuthDomainError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ApiErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AuthDomainError";
  }
}

export interface AuthRequestContext {
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface PublicAuthIdentity {
  user: {
    id: string;
    name: string;
    email: string;
  };
  tenant: {
    id: string;
    name: string;
    slug: string;
    role: string;
  };
  session: {
    id: string;
    expiresAt: string;
  };
}

export async function registerWithInitialTenant(
  db: Database,
  input: RegisterInput,
  context: AuthRequestContext = {},
  hooks?: { beforeCommit?: () => void },
): Promise<{ identity: PublicAuthIdentity; rawSessionToken: string; expiresAt: Date }> {
  const emailNormalized = normalizeEmail(input.email);

  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.emailNormalized, emailNormalized))
    .limit(1);

  if (existing.length > 0) {
    throw new AuthDomainError(409, "STATE_CONFLICT", "Não foi possível concluir o cadastro.");
  }

  const passwordHash = await hashPassword(input.password);
  const tenantId = crypto.randomUUID();
  const slug = buildTenantSlug(input.organizationName);

  try {
    return await withTenantTransaction(db, tenantId, async (tx) => {
      const [createdUser] = await tx
        .insert(users)
        .values({
          emailNormalized,
          name: input.name,
          passwordHash,
          status: "active",
        })
        .returning({
          id: users.id,
          name: users.name,
          emailNormalized: users.emailNormalized,
        });

      const [createdTenant] = await tx
        .insert(tenants)
        .values({
          id: tenantId,
          name: input.organizationName,
          slug,
          status: "active",
          planCode: "starter",
        })
        .returning({
          id: tenants.id,
          name: tenants.name,
          slug: tenants.slug,
        });

      const [createdMember] = await tx
        .insert(tenantMembers)
        .values({
          tenantId: createdTenant!.id,
          userId: createdUser!.id,
          role: "owner",
          status: "active",
        })
        .returning({
          role: tenantMembers.role,
        });

      await appendAuditEvent(tx, {
        tenantId: createdTenant!.id,
        eventType: "auth.registered",
        actorType: "user",
        actorId: createdUser!.id,
        metadata: {
          role: createdMember!.role,
          ipAddress: context.ipAddress ?? null,
          userAgent: context.userAgent ?? null,
        },
      });

      const { session, rawToken } = await createSessionInTx(tx, {
        tenantId: createdTenant!.id,
        userId: createdUser!.id,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });

      if (hooks?.beforeCommit) {
        hooks.beforeCommit();
      }

      return {
        identity: {
          user: {
            id: createdUser!.id,
            name: createdUser!.name,
            email: createdUser!.emailNormalized,
          },
          tenant: {
            id: createdTenant!.id,
            name: createdTenant!.name,
            slug: createdTenant!.slug,
            role: createdMember!.role,
          },
          session: {
            id: session.id,
            expiresAt: session.expiresAt.toISOString(),
          },
        },
        rawSessionToken: rawToken,
        expiresAt: session.expiresAt,
      };
    });
  } catch (err) {
    if (err instanceof AuthDomainError) throw err;
    const pgCode = (err as { code?: string })?.code;
    if (pgCode === "23505") {
      throw new AuthDomainError(409, "STATE_CONFLICT", "Não foi possível concluir o cadastro.");
    }
    throw err;
  }
}

async function resolveActiveMembership(
  db: Database,
  userId: string,
): Promise<{ tenantId: string; role: string } | null> {
  const res = await db.execute<{ tenant_id: string; role: string; status: string }>(sql`
    SELECT tenant_id, role, status
    FROM public.auth_resolve_user_memberships(${userId})
    LIMIT 1
  `);

  const row = res.rows[0];
  if (!row) return null;
  return { tenantId: row.tenant_id, role: row.role };
}

export async function loginWithPassword(
  db: Database,
  input: LoginInput,
  context: AuthRequestContext = {},
): Promise<{ identity: PublicAuthIdentity; rawSessionToken: string; expiresAt: Date }> {
  const emailNormalized = normalizeEmail(input.email);
  const rateKey = buildLoginRateLimitKey(context.ipAddress ?? "unknown", emailNormalized);

  const limitStatus = await consumeLoginAttempt(db, rateKey);
  if (!limitStatus.allowed) {
    throw new AuthDomainError(
      429,
      "RATE_LIMITED",
      "Muitas tentativas de login. Aguarde antes de tentar novamente.",
    );
  }

  const [user] = await db
    .select({
      id: users.id,
      name: users.name,
      emailNormalized: users.emailNormalized,
      passwordHash: users.passwordHash,
      status: users.status,
    })
    .from(users)
    .where(eq(users.emailNormalized, emailNormalized))
    .limit(1);

  const passwordValid =
    user && user.status === "active" && user.passwordHash
      ? await verifyPassword(user.passwordHash, input.password)
      : false;

  if (!user || !passwordValid) {
    if (user) {
      const membership = await resolveActiveMembership(db, user.id);
      if (membership) {
        await withTenantTransaction(db, membership.tenantId, async (tx) => {
          await appendAuditEvent(tx, {
            tenantId: membership.tenantId,
            eventType: "auth.login.failed",
            actorType: "user",
            actorId: user.id,
            metadata: {
              reason: "invalid_credentials",
              ipAddress: context.ipAddress ?? null,
              userAgent: context.userAgent ?? null,
            },
          });
        });
      }
    }

    throw new AuthDomainError(401, "UNAUTHENTICATED", "E-mail ou senha inválidos.");
  }

  const membership = await resolveActiveMembership(db, user.id);
  if (!membership) {
    throw new AuthDomainError(403, "FORBIDDEN", "Nenhuma organização ativa vinculada à conta.");
  }

  await clearRateLimit(db, rateKey);

  return withTenantTransaction(db, membership.tenantId, async (tx) => {
    const [tenant] = await tx
      .select({
        id: tenants.id,
        name: tenants.name,
        slug: tenants.slug,
        status: tenants.status,
      })
      .from(tenants)
      .where(and(eq(tenants.id, membership.tenantId), eq(tenants.status, "active")))
      .limit(1);

    if (!tenant) {
      throw new AuthDomainError(403, "FORBIDDEN", "Organização indisponível.");
    }

    const { session, rawToken } = await createSessionInTx(tx, {
      tenantId: tenant.id,
      userId: user.id,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    await appendAuditEvent(tx, {
      tenantId: tenant.id,
      eventType: "auth.login.succeeded",
      actorType: "user",
      actorId: user.id,
      metadata: {
        sessionId: session.id,
        ipAddress: context.ipAddress ?? null,
        userAgent: context.userAgent ?? null,
      },
    });

    return {
      identity: {
        user: {
          id: user.id,
          name: user.name,
          email: user.emailNormalized,
        },
        tenant: {
          id: tenant.id,
          name: tenant.name,
          slug: tenant.slug,
          role: membership.role,
        },
        session: {
          id: session.id,
          expiresAt: session.expiresAt.toISOString(),
        },
      },
      rawSessionToken: rawToken,
      expiresAt: session.expiresAt,
    };
  });
}

export async function logoutByRawToken(
  db: Database,
  rawToken: string | null,
  context: AuthRequestContext = {},
): Promise<{ revoked: boolean }> {
  if (!rawToken) return { revoked: false };

  const lookup = await lookupActiveSessionByRawToken(db, rawToken);
  if (!lookup) return { revoked: false };

  return withTenantTransaction(db, lookup.tenantId, async (tx) => {
    const revoked = await revokeSessionInTx(tx, lookup.sessionId);
    if (revoked) {
      await appendAuditEvent(tx, {
        tenantId: lookup.tenantId,
        eventType: "auth.logout",
        actorType: "user",
        actorId: lookup.userId,
        metadata: {
          sessionId: lookup.sessionId,
          ipAddress: context.ipAddress ?? null,
          userAgent: context.userAgent ?? null,
        },
      });
    }
    return { revoked };
  });
}

export async function getAuthenticatedMe(
  db: Database,
  rawToken: string | null,
): Promise<PublicAuthIdentity | null> {
  if (!rawToken) return null;

  const lookup = await lookupActiveSessionByRawToken(db, rawToken);
  if (!lookup) return null;

  return withTenantTransaction(db, lookup.tenantId, async (tx) => {
    const [row] = await tx
      .select({
        userId: users.id,
        userName: users.name,
        userEmail: users.emailNormalized,
        userStatus: users.status,
        tenantId: tenants.id,
        tenantName: tenants.name,
        tenantSlug: tenants.slug,
        tenantStatus: tenants.status,
        role: tenantMembers.role,
        memberStatus: tenantMembers.status,
      })
      .from(tenantMembers)
      .innerJoin(users, eq(users.id, tenantMembers.userId))
      .innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId))
      .where(
        and(
          eq(tenantMembers.tenantId, lookup.tenantId),
          eq(tenantMembers.userId, lookup.userId),
        ),
      )
      .limit(1);

    if (
      !row ||
      row.userStatus !== "active" ||
      row.tenantStatus !== "active" ||
      row.memberStatus !== "active"
    ) {
      return null;
    }

    return {
      user: {
        id: row.userId,
        name: row.userName,
        email: row.userEmail,
      },
      tenant: {
        id: row.tenantId,
        name: row.tenantName,
        slug: row.tenantSlug,
        role: row.role,
      },
      session: {
        id: lookup.sessionId,
        expiresAt: lookup.expiresAt.toISOString(),
      },
    };
  });
}
