import { and, eq, sql } from "drizzle-orm";
import {
  type Database,
  TENANT_CONTEXT_SETTING,
  tenantMembers,
  tenants,
  withTenantTransaction,
} from "@/infrastructure/database";
import { appendAuditEvent } from "@/modules/audit";
import {
  AuthDomainError,
  type AuthRequestContext,
  createSessionInTx,
  type PublicAuthIdentity,
  revokeSessionInTx,
} from "@/modules/auth";
import { assertPermission } from "@/modules/members";

export interface UserTenantSummary {
  id: string;
  name: string;
  slug: string;
  role: string;
  active: boolean;
}

export async function listUserTenants(
  db: Database,
  identity: PublicAuthIdentity,
): Promise<UserTenantSummary[]> {
  assertPermission(identity.tenant.role, "tenants:read");

  const membershipsRes = await db.execute<{
    tenant_id: string;
    role: string;
    status: string;
  }>(sql`
    SELECT tenant_id, role, status
    FROM public.auth_resolve_user_memberships(${identity.user.id})
  `);

  const results: UserTenantSummary[] = [];
  for (const row of membershipsRes.rows) {
    const tenantInfo = await withTenantTransaction(db, row.tenant_id, async (tx) => {
      const [t] = await tx
        .select({
          id: tenants.id,
          name: tenants.name,
          slug: tenants.slug,
          status: tenants.status,
        })
        .from(tenants)
        .where(and(eq(tenants.id, row.tenant_id), eq(tenants.status, "active")))
        .limit(1);
      return t ?? null;
    });

    if (tenantInfo) {
      results.push({
        id: tenantInfo.id,
        name: tenantInfo.name,
        slug: tenantInfo.slug,
        role: row.role,
        active: tenantInfo.id === identity.tenant.id,
      });
    }
  }

  return results;
}

export async function switchActiveTenant(
  db: Database,
  identity: PublicAuthIdentity,
  targetTenantId: string,
  context: AuthRequestContext = {},
): Promise<{
  identity: PublicAuthIdentity;
  rawSessionToken: string;
  expiresAt: Date;
}> {
  if (targetTenantId === identity.tenant.id) {
    throw new AuthDomainError(409, "STATE_CONFLICT", "Organização já está ativa na sessão.");
  }

  return db.transaction(async (tx) => {
    // 1. Muda contexto transacional para o tenant destino
    await tx.execute(
      sql`SELECT set_config(${TENANT_CONTEXT_SETTING}, ${targetTenantId}, true)`,
    );

    const [targetRow] = await tx
      .select({
        tenantId: tenants.id,
        tenantName: tenants.name,
        tenantSlug: tenants.slug,
        tenantStatus: tenants.status,
        role: tenantMembers.role,
        memberStatus: tenantMembers.status,
      })
      .from(tenantMembers)
      .innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId))
      .where(
        and(
          eq(tenantMembers.tenantId, targetTenantId),
          eq(tenantMembers.userId, identity.user.id),
        ),
      )
      .limit(1);

    if (!targetRow || targetRow.tenantStatus !== "active" || targetRow.memberStatus !== "active") {
      throw new AuthDomainError(403, "FORBIDDEN", "Acesso negado à organização solicitada.");
    }

    const { session: newSession, rawToken } = await createSessionInTx(tx, {
      tenantId: targetRow.tenantId,
      userId: identity.user.id,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    await appendAuditEvent(tx, {
      tenantId: targetRow.tenantId,
      eventType: "tenant.switched",
      actorType: "user",
      actorId: identity.user.id,
      metadata: {
        fromTenantId: identity.tenant.id,
        toTenantId: targetRow.tenantId,
        newSessionId: newSession.id,
        ipAddress: context.ipAddress ?? null,
      },
    });

    // 2. Retorna contexto para o tenant anterior e revoga a sessão antiga na mesma transação
    await tx.execute(
      sql`SELECT set_config(${TENANT_CONTEXT_SETTING}, ${identity.tenant.id}, true)`,
    );

    await revokeSessionInTx(tx, identity.session.id);

    await appendAuditEvent(tx, {
      tenantId: identity.tenant.id,
      eventType: "auth.session_switched",
      actorType: "user",
      actorId: identity.user.id,
      metadata: {
        revokedSessionId: identity.session.id,
        toTenantId: targetRow.tenantId,
      },
    });

    return {
      identity: {
        user: identity.user,
        tenant: {
          id: targetRow.tenantId,
          name: targetRow.tenantName,
          slug: targetRow.tenantSlug,
          role: targetRow.role,
        },
        session: {
          id: newSession.id,
          expiresAt: newSession.expiresAt.toISOString(),
        },
      },
      rawSessionToken: rawToken,
      expiresAt: newSession.expiresAt,
    };
  });
}
