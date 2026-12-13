import { and, eq, isNull, sql } from "drizzle-orm";
import {
  type Database,
  sessions,
  tenantMembers,
  type TenantRole,
  users,
  withTenantTransaction,
} from "@/infrastructure/database";
import { appendAuditEvent } from "@/modules/audit";
import { AuthDomainError, type PublicAuthIdentity } from "@/modules/auth";
import { assertCanManageTargetMember, assertPermission } from "./rbac";
import type { UpdateMemberInput } from "./schemas";

export interface PublicMemberItem {
  id: string;
  userId: string;
  name: string;
  email: string;
  role: TenantRole;
  status: string;
  createdAt: string;
}

export async function listTenantMembers(
  db: Database,
  identity: PublicAuthIdentity,
): Promise<PublicMemberItem[]> {
  assertPermission(identity.tenant.role, "members:read");

  return withTenantTransaction(db, identity.tenant.id, async (tx) => {
    const rows = await tx
      .select({
        id: tenantMembers.id,
        userId: tenantMembers.userId,
        name: users.name,
        email: users.emailNormalized,
        role: tenantMembers.role,
        status: tenantMembers.status,
        createdAt: tenantMembers.createdAt,
      })
      .from(tenantMembers)
      .innerJoin(users, eq(users.id, tenantMembers.userId))
      .where(eq(tenantMembers.tenantId, identity.tenant.id));

    return rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      name: r.name,
      email: r.email,
      role: r.role,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
    }));
  });
}

async function lockActiveOwnersAndEnsureNotLast(
  tx: Parameters<Parameters<typeof withTenantTransaction>[2]>[0],
  tenantId: string,
  targetMemberId: string,
): Promise<void> {
  const lockedOwners = await tx.execute<{ id: string }>(sql`
    SELECT id
    FROM public.tenant_members
    WHERE tenant_id = ${tenantId}
      AND role = 'owner'
      AND status = 'active'
    FOR UPDATE
  `);

  const isTargetOnlyOwner =
    lockedOwners.rows.length <= 1 &&
    lockedOwners.rows.some((row) => row.id === targetMemberId);

  if (isTargetOnlyOwner) {
    throw new AuthDomainError(
      409,
      "STATE_CONFLICT",
      "Não é possível remover ou rebaixar o último proprietário ativo da organização.",
    );
  }
}

export async function updateTenantMember(
  db: Database,
  identity: PublicAuthIdentity,
  memberId: string,
  input: UpdateMemberInput,
): Promise<{ id: string; role: TenantRole; status: string }> {
  assertPermission(identity.tenant.role, "members:update");

  return withTenantTransaction(db, identity.tenant.id, async (tx) => {
    // Lock determinístico na linha do tenant evita deadlock entre mutações concorrentes de owners
    await tx.execute(sql`
      SELECT id FROM public.tenants WHERE id = ${identity.tenant.id} FOR UPDATE
    `);

    const lockedTargetRes = await tx.execute<{
      id: string;
      user_id: string;
      role: TenantRole;
      status: string;
    }>(sql`
      SELECT id, user_id, role, status
      FROM public.tenant_members
      WHERE id = ${memberId}
        AND tenant_id = ${identity.tenant.id}
      FOR UPDATE
    `);

    const target = lockedTargetRes.rows[0];
    if (!target) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Membro não encontrado.");
    }

    assertCanManageTargetMember({
      actorRole: identity.tenant.role,
      targetCurrentRole: target.role,
      nextRole: input.role,
    });

    const willDemoteOwner =
      target.role === "owner" &&
      target.status === "active" &&
      ((input.role !== undefined && input.role !== "owner") ||
        input.status === "suspended");

    if (willDemoteOwner) {
      await lockActiveOwnersAndEnsureNotLast(tx, identity.tenant.id, target.id);
    }

    const nextRole = input.role ?? target.role;
    const nextStatus = input.status ?? target.status;

    const [updated] = await tx
      .update(tenantMembers)
      .set({
        role: nextRole,
        status: nextStatus,
      })
      .where(
        and(eq(tenantMembers.id, target.id), eq(tenantMembers.tenantId, identity.tenant.id)),
      )
      .returning({
        id: tenantMembers.id,
        role: tenantMembers.role,
        status: tenantMembers.status,
      });

    if (nextStatus === "suspended") {
      await tx
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(sessions.tenantId, identity.tenant.id),
            eq(sessions.userId, target.user_id),
            isNull(sessions.revokedAt),
          ),
        );
    }

    await appendAuditEvent(tx, {
      tenantId: identity.tenant.id,
      eventType: "member.updated",
      actorType: "user",
      actorId: identity.user.id,
      metadata: {
        targetMemberId: target.id,
        targetUserId: target.user_id,
        previousRole: target.role,
        nextRole,
        previousStatus: target.status,
        nextStatus,
      },
    });

    return updated!;
  });
}

export async function removeTenantMember(
  db: Database,
  identity: PublicAuthIdentity,
  memberId: string,
): Promise<{ removed: true; id: string }> {
  assertPermission(identity.tenant.role, "members:remove");

  return withTenantTransaction(db, identity.tenant.id, async (tx) => {
    // Lock determinístico na linha do tenant evita deadlock entre mutações concorrentes de owners
    await tx.execute(sql`
      SELECT id FROM public.tenants WHERE id = ${identity.tenant.id} FOR UPDATE
    `);

    const lockedTargetRes = await tx.execute<{
      id: string;
      user_id: string;
      role: TenantRole;
      status: string;
    }>(sql`
      SELECT id, user_id, role, status
      FROM public.tenant_members
      WHERE id = ${memberId}
        AND tenant_id = ${identity.tenant.id}
      FOR UPDATE
    `);

    const target = lockedTargetRes.rows[0];
    if (!target) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Membro não encontrado.");
    }

    assertCanManageTargetMember({
      actorRole: identity.tenant.role,
      targetCurrentRole: target.role,
    });

    if (target.role === "owner" && target.status === "active") {
      await lockActiveOwnersAndEnsureNotLast(tx, identity.tenant.id, target.id);
    }

    await tx
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(sessions.tenantId, identity.tenant.id),
          eq(sessions.userId, target.user_id),
          isNull(sessions.revokedAt),
        ),
      );

    await tx
      .delete(tenantMembers)
      .where(
        and(eq(tenantMembers.id, target.id), eq(tenantMembers.tenantId, identity.tenant.id)),
      );

    await appendAuditEvent(tx, {
      tenantId: identity.tenant.id,
      eventType: "member.removed",
      actorType: "user",
      actorId: identity.user.id,
      metadata: {
        targetMemberId: target.id,
        targetUserId: target.user_id,
        removedRole: target.role,
      },
    });

    return { removed: true, id: target.id };
  });
}
