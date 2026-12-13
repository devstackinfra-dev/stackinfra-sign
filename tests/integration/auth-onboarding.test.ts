import crypto from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  GET as meRoute,
} from "@/app/api/v1/auth/me/route";
import {
  POST as loginRoute,
} from "@/app/api/v1/auth/login/route";
import {
  POST as logoutRoute,
} from "@/app/api/v1/auth/logout/route";
import {
  POST as registerRoute,
} from "@/app/api/v1/auth/register/route";
import { sha256Hex } from "@/infrastructure/crypto";
import {
  auditEvents,
  closeDb,
  createDatabasePool,
  createDrizzleClient,
  type Database,
  sessions,
  tenantMembers,
  tenants,
  users,
  withTenantTransaction,
} from "@/infrastructure/database";
import { runMigrations } from "@/infrastructure/database/migrate";
import {
  cleanupExpiredRateLimits,
  lookupActiveSessionByRawToken,
  registerWithInitialTenant,
} from "@/modules/auth";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const testMigrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

function extractCookieValue(setCookieHeader: string | null): string {
  expect(setCookieHeader).toBeTruthy();
  const firstPair = setCookieHeader!.split(";")[0]!;
  return firstPair;
}

describe.skipIf(!testDatabaseUrl || !testMigrationUrl)(
  "Etapa 3A — Auth, Sessões, Onboarding, CSRF e Rate Limit (PostgreSQL 16 real)",
  () => {
    let appPool: Pool;
    let appDb: Database;
    const runId = crypto.randomUUID().slice(0, 8);
    const origin = "http://localhost:3000";

    beforeAll(async () => {
      process.env.DATABASE_URL = testDatabaseUrl;
      process.env.APP_URL = origin;
      await runMigrations(testMigrationUrl!);
      appPool = createDatabasePool(testDatabaseUrl!);
      appDb = createDrizzleClient(appPool);
    });

    afterAll(async () => {
      await closeDb();
      if (appPool) {
        await appPool.end();
      }
    });

    it("garante privilégios mínimos e testes negativos das funções SECURITY DEFINER", async () => {
      const rolesRes = await appPool.query<{
        rolname: string;
        rolcanlogin: boolean;
        rolsuper: boolean;
        rolbypassrls: boolean;
      }>(
        `SELECT rolname, rolcanlogin, rolsuper, rolbypassrls
         FROM pg_roles
         WHERE rolname IN ('stacksign_app', 'stacksign_auth_lookup')
         ORDER BY rolname`,
      );

      const appRole = rolesRes.rows.find((r) => r.rolname === "stacksign_app");
      const lookupRole = rolesRes.rows.find((r) => r.rolname === "stacksign_auth_lookup");

      expect(appRole).toEqual({
        rolname: "stacksign_app",
        rolcanlogin: true,
        rolsuper: false,
        rolbypassrls: false,
      });
      expect(lookupRole).toEqual({
        rolname: "stacksign_auth_lookup",
        rolcanlogin: false,
        rolsuper: false,
        rolbypassrls: false,
      });

      // stacksign_app não pode assumir a role stacksign_auth_lookup
      await expect(appPool.query("SET ROLE stacksign_auth_lookup")).rejects.toThrow();

      // PUBLIC não pode executar as funções SECURITY DEFINER
      const privRes = await appPool.query<{ fn: string; public_exec: boolean }>(`
        SELECT p.proname AS fn,
               has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
        FROM pg_proc p
        WHERE p.proname IN ('auth_resolve_user_memberships', 'auth_lookup_session_by_token_hash')
        ORDER BY p.proname
      `);
      expect(privRes.rows).toHaveLength(2);
      for (const row of privRes.rows) {
        expect(row.public_exec).toBe(false);
      }

      // Consulta direta fora de transação continua bloqueada pelo RLS,
      // mesmo se a aplicação tentar definir app.lookup_user_id / app.lookup_token_hash manualmente
      await appDb.transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('app.lookup_user_id', ${crypto.randomUUID()}, true)`);
        await tx.execute(sql`SELECT set_config('app.lookup_token_hash', 'fake-hash', true)`);
        expect(await tx.select().from(sessions)).toHaveLength(0);
        expect(await tx.select().from(tenantMembers)).toHaveLength(0);
      });
    });

    it("executa rollback integral quando o cadastro falha no meio da transação", async () => {
      const failEmail = `rollback-${runId}@stacksign.test`;

      await expect(
        registerWithInitialTenant(
          appDb,
          {
            name: "Usuário Rollback",
            email: failEmail,
            password: "Password#123",
            organizationName: "Org Rollback",
          },
          { ipAddress: "127.0.0.1" },
          {
            beforeCommit: () => {
              throw new Error("Falha simulada antes do commit");
            },
          },
        ),
      ).rejects.toThrow("Falha simulada antes do commit");

      const remainingUsers = await appDb
        .select()
        .from(users)
        .where(eq(users.emailNormalized, failEmail));
      expect(remainingUsers).toHaveLength(0);
    });

    it("cadastra usuário + tenant + owner + auditoria + sessão e rejeita CSRF/duplicidade", async () => {
      const emailA = `ownera-${runId}@stacksign.test`;

      // CSRF bloqueado em register
      const csrfFail = await registerRoute(
        new Request(`${origin}/api/v1/auth/register`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: "https://evil.example" },
          body: JSON.stringify({
            name: "Owner A",
            email: emailA,
            password: "Password#123",
            organizationName: "Org A",
          }),
        }),
      );
      expect(csrfFail.status).toBe(403);

      // Payload inválido
      const badReq = await registerRoute(
        new Request(`${origin}/api/v1/auth/register`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({ name: "A", email: "x", password: "1", organizationName: "" }),
        }),
      );
      expect(badReq.status).toBe(400);

      // Cadastro válido (tentando injetar tenant_id e role indevidos)
      const regRes = await registerRoute(
        new Request(`${origin}/api/v1/auth/register`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin,
            "x-forwarded-for": "203.0.113.10",
            "user-agent": "Vitest-Integration",
          },
          body: JSON.stringify({
            name: "Owner A",
            email: emailA.toUpperCase(),
            password: "Password#123",
            organizationName: "Escritório A",
            tenant_id: crypto.randomUUID(),
            role: "superadmin",
          }),
        }),
      );
      expect(regRes.status).toBe(201);

      const regBody = await regRes.json();
      expect(regBody.user.email).toBe(emailA);
      expect(regBody.tenant.role).toBe("owner");
      expect(JSON.stringify(regBody)).not.toContain("Password#123");
      expect(JSON.stringify(regBody)).not.toContain("$argon2id$");
      expect(JSON.stringify(regBody)).not.toContain("tokenHash");

      const setCookie = regRes.headers.get("set-cookie");
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toMatch(/SameSite=Lax/i);
      expect(setCookie).toContain("Path=/");

      const cookiePair = extractCookieValue(setCookie);
      const rawToken = decodeURIComponent(cookiePair.split("=")[1]!);

      // Verifica no banco que senha é Argon2id e token é apenas hash SHA-256
      const [dbUser] = await appDb
        .select()
        .from(users)
        .where(eq(users.emailNormalized, emailA));
      expect(dbUser?.passwordHash?.startsWith("$argon2id$")).toBe(true);

      await withTenantTransaction(appDb, regBody.tenant.id, async (tx) => {
        const [dbSess] = await tx.select().from(sessions);
        expect(dbSess?.tokenHash).toBe(sha256Hex(rawToken));
        expect(dbSess?.tokenHash).not.toBe(rawToken);

        const events = await tx.select().from(auditEvents);
        expect(events.some((e) => e.eventType === "auth.registered")).toBe(true);
        expect(JSON.stringify(events)).not.toContain("Password#123");
      });

      // Email duplicado rejeitado
      const dupRes = await registerRoute(
        new Request(`${origin}/api/v1/auth/register`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({
            name: "Owner A2",
            email: emailA,
            password: "Password#123",
            organizationName: "Escritório A2",
          }),
        }),
      );
      expect(dupRes.status).toBe(409);

      // /me autenticado funciona e não vaza segredos
      const meRes = await meRoute(
        new Request(`${origin}/api/v1/auth/me`, {
          method: "GET",
          headers: { cookie: cookiePair },
        }),
      );
      expect(meRes.status).toBe(200);
      const meBody = await meRes.json();
      expect(meBody.user.id).toBe(regBody.user.id);
      expect(meBody.tenant.id).toBe(regBody.tenant.id);
      expect(meBody.tenant.role).toBe("owner");

      // /me sem cookie retorna 401
      const unauthMe = await meRoute(new Request(`${origin}/api/v1/auth/me`, { method: "GET" }));
      expect(unauthMe.status).toBe(401);

      // Logout revoga sessão e bloqueia reutilização; chamada repetida continua segura
      const logoutCsrfFail = await logoutRoute(
        new Request(`${origin}/api/v1/auth/logout`, {
          method: "POST",
          headers: { cookie: cookiePair, origin: "https://evil.example" },
        }),
      );
      expect(logoutCsrfFail.status).toBe(403);

      const logoutRes = await logoutRoute(
        new Request(`${origin}/api/v1/auth/logout`, {
          method: "POST",
          headers: { cookie: cookiePair, origin },
        }),
      );
      expect(logoutRes.status).toBe(200);

      const meAfterLogout = await meRoute(
        new Request(`${origin}/api/v1/auth/me`, {
          method: "GET",
          headers: { cookie: cookiePair },
        }),
      );
      expect(meAfterLogout.status).toBe(401);

      const logoutRepeat = await logoutRoute(
        new Request(`${origin}/api/v1/auth/logout`, {
          method: "POST",
          headers: { cookie: cookiePair, origin },
        }),
      );
      expect(logoutRepeat.status).toBe(200);
    });

    it("valida login, mensagens genéricas, sessão expirada, rate limit concorrente e isolamento entre tenants", async () => {
      const emailB = `ownerb-${runId}@stacksign.test`;
      const regB = await registerRoute(
        new Request(`${origin}/api/v1/auth/register`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({
            name: "Owner B",
            email: emailB,
            password: "PasswordB#123",
            organizationName: "Escritório B",
          }),
        }),
      );
      expect(regB.status).toBe(201);
      const bodyB = await regB.json();

      // Usuário inexistente e senha incorreta retornam exatamente a mesma mensagem genérica 401
      const noUserRes = await loginRoute(
        new Request(`${origin}/api/v1/auth/login`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin,
            "x-forwarded-for": "198.51.100.1",
          },
          body: JSON.stringify({ email: `naoexiste-${runId}@stacksign.test`, password: "x" }),
        }),
      );
      const wrongPassRes = await loginRoute(
        new Request(`${origin}/api/v1/auth/login`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin,
            "x-forwarded-for": "198.51.100.2",
          },
          body: JSON.stringify({ email: emailB, password: "WrongPassword" }),
        }),
      );
      expect(noUserRes.status).toBe(401);
      expect(wrongPassRes.status).toBe(401);
      const noUserErr = await noUserRes.json();
      const wrongPassErr = await wrongPassRes.json();
      expect(noUserErr.error.message).toBe(wrongPassErr.error.message);

      // Login válido
      const loginOk = await loginRoute(
        new Request(`${origin}/api/v1/auth/login`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin,
            "x-forwarded-for": "198.51.100.2",
          },
          body: JSON.stringify({ email: emailB, password: "PasswordB#123" }),
        }),
      );
      expect(loginOk.status).toBe(200);
      const loginCookie = extractCookieValue(loginOk.headers.get("set-cookie"));
      const loginBody = await loginOk.json();
      expect(loginBody.tenant.id).toBe(bodyB.tenant.id);

      // Sessão expirada é rejeitada com 401
      await withTenantTransaction(appDb, bodyB.tenant.id, async (tx) => {
        await tx
          .update(sessions)
          .set({ expiresAt: new Date(Date.now() - 60_000) })
          .where(eq(sessions.id, loginBody.session.id));
      });
      const expiredMe = await meRoute(
        new Request(`${origin}/api/v1/auth/me`, {
          method: "GET",
          headers: { cookie: loginCookie },
        }),
      );
      expect(expiredMe.status).toBe(401);

      // Rate limit concorrente: 6 tentativas paralelas erradas devem acionar 429
      const burst = await Promise.all(
        Array.from({ length: 6 }, () =>
          loginRoute(
            new Request(`${origin}/api/v1/auth/login`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                origin,
                "x-forwarded-for": "198.51.100.99",
              },
              body: JSON.stringify({ email: emailB, password: "WrongBurstPassword" }),
            }),
          ),
        ),
      );
      expect(burst.some((r) => r.status === 429)).toBe(true);

      // Limpeza de rate limits executa sem erro
      await expect(cleanupExpiredRateLimits(appDb)).resolves.toBeGreaterThanOrEqual(0);

      // Isolamento entre Tenant B e outro tenant: Tenant B não enxerga outros tenants
      await withTenantTransaction(appDb, bodyB.tenant.id, async (tx) => {
        const visibleTenants = await tx.select().from(tenants);
        expect(visibleTenants.map((t) => t.id)).toEqual([bodyB.tenant.id]);
      });
    });

    it("valida lookup controlado (inexistente/válida/revogada), escopo de memberships e limpeza de GUCs", async () => {
      // 1. Lookup de sessão inexistente retorna null / 0 linhas
      const nonexistent = await lookupActiveSessionByRawToken(
        appDb,
        `token-inexistente-${runId}-123456`,
      );
      expect(nonexistent).toBeNull();

      // Cria duas organizações isoladas (C e D)
      const regC = await registerWithInitialTenant(appDb, {
        name: "User C",
        email: `userc-${runId}@stacksign.test`,
        password: "PasswordC#123",
        organizationName: "Org C",
      });
      const regD = await registerWithInitialTenant(appDb, {
        name: "User D",
        email: `userd-${runId}@stacksign.test`,
        password: "PasswordD#123",
        organizationName: "Org D",
      });

      // 2. Sessão válida é resolvida e pertence exclusivamente ao tenant C
      const activeC = await lookupActiveSessionByRawToken(appDb, regC.rawSessionToken);
      expect(activeC?.tenantId).toBe(regC.identity.tenant.id);
      expect(activeC?.userId).toBe(regC.identity.user.id);

      // 3. Sessão revogada retorna revoked_at na função e null em lookupActiveSessionByRawToken
      await withTenantTransaction(appDb, regC.identity.tenant.id, async (tx) => {
        await tx
          .update(sessions)
          .set({ revokedAt: new Date() })
          .where(eq(sessions.id, regC.identity.session.id));
      });
      expect(await lookupActiveSessionByRawToken(appDb, regC.rawSessionToken)).toBeNull();

      const rawRevokedLookup = await appDb.execute<{ revoked_at: Date | null }>(sql`
        SELECT revoked_at
        FROM public.auth_lookup_session_by_token_hash(${sha256Hex(regC.rawSessionToken)})
      `);
      expect(rawRevokedLookup.rows[0]?.revoked_at).not.toBeNull();

      // 4. auth_resolve_user_memberships retorna somente memberships do próprio user_id
      const membershipsC = await appDb.execute<{ tenant_id: string }>(sql`
        SELECT tenant_id FROM public.auth_resolve_user_memberships(${regC.identity.user.id})
      `);
      expect(membershipsC.rows.map((r) => r.tenant_id)).toEqual([regC.identity.tenant.id]);
      expect(membershipsC.rows.map((r) => r.tenant_id)).not.toContain(regD.identity.tenant.id);

      const membershipsUnknown = await appDb.execute<{ tenant_id: string }>(sql`
        SELECT tenant_id FROM public.auth_resolve_user_memberships(${crypto.randomUUID()})
      `);
      expect(membershipsUnknown.rows).toHaveLength(0);

      // 5. GUCs de lookup não vazam após chamadas nem após rollback
      await expect(
        appDb.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT * FROM public.auth_resolve_user_memberships(${regD.identity.user.id})`,
          );
          throw new Error("Rollback proposital");
        }),
      ).rejects.toThrow("Rollback proposital");

      const gucState = await appPool.query<{ uid: string | null; thash: string | null }>(`
        SELECT NULLIF(current_setting('app.lookup_user_id', true), '') AS uid,
               NULLIF(current_setting('app.lookup_token_hash', true), '') AS thash
      `);
      expect(gucState.rows[0]?.uid).toBeNull();
      expect(gucState.rows[0]?.thash).toBeNull();
    });
  },
);
