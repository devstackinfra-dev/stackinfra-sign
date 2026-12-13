import type { TenantRole } from "@/infrastructure/database";
import { AuthDomainError } from "@/modules/auth";

export const PERMISSIONS = [
  "members:read",
  "members:invite",
  "members:update",
  "members:remove",
  "api_keys:read",
  "api_keys:manage",
  "documents:read",
  "documents:write",
  "documents:delete",
  "audit:read",
  "tenants:read",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<TenantRole, ReadonlySet<Permission>> = {
  owner: new Set<Permission>([
    "members:read",
    "members:invite",
    "members:update",
    "members:remove",
    "api_keys:read",
    "api_keys:manage",
    "documents:read",
    "documents:write",
    "documents:delete",
    "audit:read",
    "tenants:read",
  ]),
  admin: new Set<Permission>([
    "members:read",
    "members:invite",
    "members:update",
    "members:remove",
    "api_keys:read",
    "api_keys:manage",
    "documents:read",
    "documents:write",
    "documents:delete",
    "audit:read",
    "tenants:read",
  ]),
  member: new Set<Permission>([
    "members:read",
    "tenants:read",
    "documents:read",
    "documents:write",
  ]),
  viewer: new Set<Permission>(["members:read", "tenants:read", "documents:read"]),
};

export function hasPermission(role: string, permission: Permission): boolean {
  const perms = ROLE_PERMISSIONS[role as TenantRole];
  if (!perms) return false;
  return perms.has(permission);
}

export function assertPermission(role: string, permission: Permission): void {
  if (!hasPermission(role, permission)) {
    throw new AuthDomainError(
      403,
      "FORBIDDEN",
      "Permissão insuficiente para executar esta operação.",
    );
  }
}

export function assertCanManageTargetMember(input: {
  actorRole: string;
  targetCurrentRole: string;
  nextRole?: TenantRole;
}): void {
  if (input.actorRole !== "owner") {
    if (input.targetCurrentRole === "owner" || input.targetCurrentRole === "admin") {
      throw new AuthDomainError(
        403,
        "FORBIDDEN",
        "Administradores só podem gerenciar membros e visualizadores.",
      );
    }
    if (input.nextRole === "owner") {
      throw new AuthDomainError(
        403,
        "FORBIDDEN",
        "Somente proprietários podem promover um membro a proprietário.",
      );
    }
  }
}
