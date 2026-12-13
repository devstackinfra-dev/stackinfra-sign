import { describe, expect, it } from "vitest";
import {
  assertCanManageTargetMember,
  assertPermission,
  hasPermission,
  PERMISSIONS,
} from "@/modules/members";

describe("RBAC Matrix", () => {
  it("grants all permissions to owner and admin, and read-only subset to member and viewer", () => {
    for (const perm of PERMISSIONS) {
      expect(hasPermission("owner", perm)).toBe(true);
      expect(hasPermission("admin", perm)).toBe(true);
    }

    expect(hasPermission("member", "members:read")).toBe(true);
    expect(hasPermission("member", "tenants:read")).toBe(true);
    expect(hasPermission("member", "members:invite")).toBe(false);
    expect(hasPermission("member", "members:update")).toBe(false);
    expect(hasPermission("member", "members:remove")).toBe(false);
    expect(hasPermission("member", "api_keys:manage")).toBe(false);

    expect(hasPermission("viewer", "members:read")).toBe(true);
    expect(hasPermission("viewer", "tenants:read")).toBe(true);
    expect(hasPermission("viewer", "members:invite")).toBe(false);
    expect(hasPermission("viewer", "api_keys:read")).toBe(false);
    expect(hasPermission("unknown", "members:read")).toBe(false);
  });

  it("throws FORBIDDEN when permission is missing", () => {
    expect(() => assertPermission("viewer", "members:invite")).toThrow();
    expect(() => assertPermission("member", "api_keys:manage")).toThrow();
  });

  it("blocks privilege escalation by admin over owner and other admins", () => {
    expect(() =>
      assertCanManageTargetMember({
        actorRole: "admin",
        targetCurrentRole: "owner",
        nextRole: "member",
      }),
    ).toThrow();

    expect(() =>
      assertCanManageTargetMember({
        actorRole: "admin",
        targetCurrentRole: "admin",
        nextRole: "member",
      }),
    ).toThrow();

    expect(() =>
      assertCanManageTargetMember({
        actorRole: "admin",
        targetCurrentRole: "member",
        nextRole: "owner",
      }),
    ).toThrow();

    expect(() =>
      assertCanManageTargetMember({
        actorRole: "admin",
        targetCurrentRole: "member",
        nextRole: "admin",
      }),
    ).not.toThrow();

    expect(() =>
      assertCanManageTargetMember({
        actorRole: "owner",
        targetCurrentRole: "owner",
        nextRole: "admin",
      }),
    ).not.toThrow();
  });
});
