import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  computeAuditEventHash,
  generateOpaqueToken,
  hashPassword,
  sha256Hex,
  verifyPassword,
} from "@/infrastructure/crypto";
import { loginSchema, registerSchema } from "@/modules/auth";
import { verifySameOriginCsrf } from "@/shared/http";

describe("Crypto & Argon2id", () => {
  it("hashes password with Argon2id and verifies correctly", async () => {
    const hash = await hashPassword("SenhaForte#2026");

    expect(hash.startsWith("$argon2id$")).toBe(true);
    expect(await verifyPassword(hash, "SenhaForte#2026")).toBe(true);
    expect(await verifyPassword(hash, "SenhaErrada")).toBe(false);
  });

  it("generates high-entropy opaque tokens and deterministic SHA-256", () => {
    const t1 = generateOpaqueToken(32);
    const t2 = generateOpaqueToken(32);

    expect(t1).not.toBe(t2);
    expect(t1.length).toBeGreaterThanOrEqual(43);
    expect(sha256Hex(t1)).toHaveLength(64);
    expect(sha256Hex(t1)).toBe(sha256Hex(t1));
  });

  it("computes deterministic canonical audit hashes regardless of key order", () => {
    const a = canonicalJson({ b: 2, a: 1, nested: { z: true, a: "x" } });
    const b = canonicalJson({ nested: { a: "x", z: true }, a: 1, b: 2 });
    expect(a).toBe(b);

    const h1 = computeAuditEventHash({
      tenantId: "t1",
      envelopeId: null,
      signerId: null,
      eventType: "auth.registered",
      occurredAtIso: "2026-12-13T00:00:00.000Z",
      actorType: "user",
      actorId: "u1",
      metadata: { ip: "127.0.0.1", role: "owner" },
      previousEventHash: null,
    });
    const h2 = computeAuditEventHash({
      tenantId: "t1",
      envelopeId: null,
      signerId: null,
      eventType: "auth.registered",
      occurredAtIso: "2026-12-13T00:00:00.000Z",
      actorType: "user",
      actorId: "u1",
      metadata: { role: "owner", ip: "127.0.0.1" },
      previousEventHash: null,
    });
    expect(h1).toBe(h2);
  });
});

describe("CSRF same-origin protection", () => {
  it("allows matching Origin and Referer against APP_URL", () => {
    const reqOrigin = new Request("https://sign.stackinfra.com.br/api/v1/auth/login", {
      method: "POST",
      headers: { origin: "https://sign.stackinfra.com.br" },
    });
    expect(verifySameOriginCsrf(reqOrigin, "https://sign.stackinfra.com.br").ok).toBe(true);

    const reqReferer = new Request("https://sign.stackinfra.com.br/api/v1/auth/logout", {
      method: "POST",
      headers: { referer: "https://sign.stackinfra.com.br/dashboard" },
    });
    expect(verifySameOriginCsrf(reqReferer, "https://sign.stackinfra.com.br").ok).toBe(true);
  });

  it("rejects cross-origin and missing Origin/Referer", () => {
    const reqCross = new Request("https://sign.stackinfra.com.br/api/v1/auth/register", {
      method: "POST",
      headers: { origin: "https://attacker.example" },
    });
    expect(verifySameOriginCsrf(reqCross, "https://sign.stackinfra.com.br").ok).toBe(false);

    const reqMissing = new Request("https://sign.stackinfra.com.br/api/v1/auth/logout", {
      method: "POST",
    });
    expect(verifySameOriginCsrf(reqMissing, "https://sign.stackinfra.com.br").ok).toBe(false);
  });
});

describe("Auth Zod schemas", () => {
  it("validates register and login payloads", () => {
    expect(
      registerSchema.safeParse({
        name: "Ana Souza",
        email: "ANA@example.com",
        password: "Password#123",
        organizationName: "Escritório Souza",
      }).success,
    ).toBe(true);

    expect(
      registerSchema.safeParse({
        name: "A",
        email: "invalid",
        password: "123",
        organizationName: "",
      }).success,
    ).toBe(false);

    expect(
      loginSchema.safeParse({
        email: "ana@example.com",
        password: "Password#123",
      }).success,
    ).toBe(true);
  });
});
