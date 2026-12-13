import { and, desc, eq, gt, sql } from "drizzle-orm";
import { generateOpaqueToken, sha256Hex } from "@/infrastructure/crypto";
import {
  type Database,
  type InvitableRole,
  tenantInvitations,
  tenantMembers,
  users,
  withTenantTransaction,
} from "@/infrastructure/database";
import { appendAuditEvent } from "@/modules/audit";
import { AuthDomainError, type PublicAuthIdentity } from "@/modules/auth";
import { assertPermission } from "./rbac";
import type { CreateInvitationInput } from "./schemas";

export interface PublicInvitationItem {
  id: string;
  email: string;
  role: InvitableRole;
  status: string;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export async function createInvitation(
  db: Database,
  identity: PublicAuthIdentity,
  input: CreateInvitationInput,
): Promise<{ invitation: PublicInvitationItem; rawToken: string }> {
  assertPermission(identity.tenant.role, "members:invite");

  const emailNormalized = input.email.trim().toLowerCase();
  const rawToken = generateOpaqueToken(32);
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000);

  return withTenantTransaction(db, identity.tenant.id, async (tx) => {
    const existingMember = await tx
      .select({ id: tenantMembers.id })
      .from(tenantMembers)
      .innerJoin(users, eq(users.id, tenantMembers.userId))
      .where(
        and(
          eq(tenantMembers.tenantId, identity.tenant.id),
          eq(users.emailNormalized, emailNormalized),
        ),
      )
      .limit(1);

    if (existingMember.length > 0) {
      throw new AuthDomainError(
        409,
        "STATE_CONFLICT",
        "Este e-mail já pertence a um membro da organização.",
      );
    }

    const existingPending = await tx
      .select({ id: tenantInvitations.id })
      .from(tenantInvitations)
      .where(
        and(
          eq(tenantInvitations.tenantId, identity.tenant.id),
          eq(tenantInvitations.emailNormalized, emailNormalized),
          eq(tenantInvitations.status, "pending"),
          gt(tenantInvitations.expiresAt, new Date()),
        ),
      )
      .limit(1);

    if (existingPending.length > 0) {
      throw new AuthDomainError(
        409,
        "STATE_CONFLICT",
        "Já existe um convite pendente para este e-mail.",
      );
    }

    const [created] = await tx
      .insert(tenantInvitations)
      .values({
        tenantId: identity.tenant.id,
        emailNormalized,
        role: input.role,
        invitedByUserId: identity.user.id,
        tokenHash,
        status: "pending",
        expiresAt,
      })
      .returning();

    await appendAuditEvent(tx, {
      tenantId: identity.tenant.id,
      eventType: "member.invited",
      actorType: "user",
      actorId: identity.user.id,
      metadata: {
        invitationId: created!.id,
        invitedEmail: emailNormalized,
        role: created!.role,
        expiresAt: created!.expiresAt.toISOString(),
      },
    });

    return {
      invitation: {
        id: created!.id,
        email: created!.emailNormalized,
        role: created!.role,
        status: created!.status,
        expiresAt: created!.expiresAt.toISOString(),
        acceptedAt: null,
        revokedAt: null,
        createdAt: created!.createdAt.toISOString(),
      },
      rawToken,
    };
  });
}

export async function listInvitations(
  db: Database,
  identity: PublicAuthIdentity,
): Promise<PublicInvitationItem[]> {
  assertPermission(identity.tenant.role, "members:read");

  return withTenantTransaction(db, identity.tenant.id, async (tx) => {
    const rows = await tx
      .select({
        id: tenantInvitations.id,
        email: tenantInvitations.emailNormalized,
        role: tenantInvitations.role,
        status: tenantInvitations.status,
        expiresAt: tenantInvitations.expiresAt,
        acceptedAt: tenantInvitations.acceptedAt,
        revokedAt: tenantInvitations.revokedAt,
        createdAt: tenantInvitations.createdAt,
      })
      .from(tenantInvitations)
      .where(eq(tenantInvitations.tenantId, identity.tenant.id))
      .orderBy(desc(tenantInvitations.createdAt));

    return rows.map((r) => ({
      id: r.id,
      email: r.email,
      role: r.role,
      status: r.status,
      expiresAt: r.expiresAt.toISOString(),
      acceptedAt: r.acceptedAt ? r.acceptedAt.toISOString() : null,
      revokedAt: r.revokedAt ? r.revokedAt.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
    }));
  });
}

export async function revokeInvitation(
  db: Database,
  identity: PublicAuthIdentity,
  invitationId: string,
): Promise<{ id: string; status: string }> {
  assertPermission(identity.tenant.role, "members:invite");

  return withTenantTransaction(db, identity.tenant.id, async (tx) => {
    const [existing] = await tx
      .select({ id: tenantInvitations.id, status: tenantInvitations.status })
      .from(tenantInvitations)
      .where(
        and(
          eq(tenantInvitations.id, invitationId),
          eq(tenantInvitations.tenantId, identity.tenant.id),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Convite não encontrado.");
    }

    const updated = await tx
      .update(tenantInvitations)
      .set({
        status: "revoked",
        revokedAt: new Date(),
      })
      .where(
        and(
          eq(tenantInvitations.id, invitationId),
          eq(tenantInvitations.tenantId, identity.tenant.id),
          eq(tenantInvitations.status, "pending"),
        ),
      )
      .returning({
        id: tenantInvitations.id,
        status: tenantInvitations.status,
      });

    if (updated.length === 0) {
      throw new AuthDomainError(
        409,
        "STATE_CONFLICT",
        "Convite não está mais pendente para revogação.",
      );
    }

    await appendAuditEvent(tx, {
      tenantId: identity.tenant.id,
      eventType: "member.invitation_revoked",
      actorType: "user",
      actorId: identity.user.id,
      metadata: {
        invitationId,
      },
    });

    return updated[0]!;
  });
}

export async function acceptInvitation(
  db: Database,
  identity: PublicAuthIdentity,
  rawInviteToken: string,
): Promise<{ tenantId: string; role: InvitableRole; memberId: string }> {
  // Verifica no banco se a conta possui e-mail verificado (nunca simular verificação)
  const [account] = await db
    .select({
      id: users.id,
      emailNormalized: users.emailNormalized,
      emailVerifiedAt: users.emailVerifiedAt,
      status: users.status,
    })
    .from(users)
    .where(eq(users.id, identity.user.id))
    .limit(1);

  if (!account || account.status !== "active") {
    throw new AuthDomainError(403, "FORBIDDEN", "Conta de usuário indisponível.");
  }

  if (!account.emailVerifiedAt) {
    throw new AuthDomainError(
      403,
      "FORBIDDEN",
      "Verificação de e-mail obrigatória para aceitar convite.",
    );
  }

  const tokenHash = sha256Hex(rawInviteToken);
  const lookupRes = await db.execute<{
    invitation_id: string;
    tenant_id: string;
    email_normalized: string;
    role: InvitableRole;
    status: string;
    expires_at: Date | string;
  }>(sql`
    SELECT invitation_id, tenant_id, email_normalized, role, status, expires_at
    FROM public.auth_lookup_invitation_by_token_hash(${tokenHash})
  `);

  const invite = lookupRes.rows[0];
  if (!invite) {
    throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Convite inválido.");
  }

  if (invite.email_normalized !== account.emailNormalized) {
    throw new AuthDomainError(
      403,
      "FORBIDDEN",
      "Este convite pertence a outro endereço de e-mail.",
    );
  }

  return withTenantTransaction(db, invite.tenant_id, async (tx) => {
    const now = new Date();
    const updatedInvite = await tx
      .update(tenantInvitations)
      .set({
        status: "accepted",
        acceptedAt: now,
      })
      .where(
        and(
          eq(tenantInvitations.id, invite.invitation_id),
          eq(tenantInvitations.tenantId, invite.tenant_id),
          eq(tenantInvitations.status, "pending"),
          gt(tenantInvitations.expiresAt, now),
        ),
      )
      .returning({
        id: tenantInvitations.id,
        role: tenantInvitations.role,
      });

    if (updatedInvite.length === 0) {
      throw new AuthDomainError(
        409,
        "STATE_CONFLICT",
        "Convite expirado, revogado ou já utilizado.",
      );
    }

    const existingMember = await tx
      .select({ id: tenantMembers.id })
      .from(tenantMembers)
      .where(
        and(
          eq(tenantMembers.tenantId, invite.tenant_id),
          eq(tenantMembers.userId, account.id),
        ),
      )
      .limit(1);

    if (existingMember.length > 0) {
      throw new AuthDomainError(
        409,
        "STATE_CONFLICT",
        "Usuário já é membro desta organização.",
      );
    }

    const [member] = await tx
      .insert(tenantMembers)
      .values({
        tenantId: invite.tenant_id,
        userId: account.id,
        role: updatedInvite[0]!.role,
        status: "active",
      })
      .returning({
        id: tenantMembers.id,
        role: tenantMembers.role,
      });

    await appendAuditEvent(tx, {
      tenantId: invite.tenant_id,
      eventType: "member.invitation_accepted",
      actorType: "user",
      actorId: account.id,
      metadata: {
        invitationId: invite.invitation_id,
        memberId: member!.id,
        role: member!.role,
      },
    });

    return {
      tenantId: invite.tenant_id,
      role: updatedInvite[0]!.role,
      memberId: member!.id,
    };
  });
}
