import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  GET as listApiKeysRoute,
  POST as createApiKeyRoute,
} from "@/app/api/v1/api-keys/route";
import { POST as revokeApiKeyRoute } from "@/app/api/v1/api-keys/[id]/revoke/route";
import { GET as meRoute } from "@/app/api/v1/auth/me/route";
import { POST as registerRoute } from "@/app/api/v1/auth/register/route";
import { POST as acceptInviteRoute } from "@/app/api/v1/invitations/accept/route";
import {
  GET as listInvitationsRoute,
  POST as createInvitationRoute,
} from "@/app/api/v1/members/invitations/route";
import { POST as revokeInvitationRoute } from "@/app/api/v1/members/invitations/[id]/revoke/route";
import {
  DELETE as removeMemberRoute,
  PATCH as updateMemberRoute,
} from "@/app/api/v1/members/[memberId]/route";
import { GET as listMembersRoute } from "@/app/api/v1/members/route";
import { GET as listTenantsRoute } from "@/app/api/v1/tenants/route";
import { POST as switchTenantRoute } from "@/app/api/v1/tenants/switch/route";
import {
  apiKeys,
  auditEvents,
  closeDb,
  createDatabasePool,
  createDrizzleClient,
  type Database,
  tenantInvitations,
  users,
  withTenantTransaction,
} from "@/infrastructure/database";
import { runMigrations } from "@/infrastructure/database/migrate";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const testMigrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

function cookiePairFrom(res: Response): string {
  const sc = res.headers.get("set-cookie");
  expect(sc).toBeTruthy();
  return sc!.split(";")[0]!;
}

describe.skipIf(!testDatabaseUrl || !testMigrationUrl)(
  "Etapa 3B — RBAC, Membros, Convites, Troca de Tenant e API Keys (PostgreSQL 16 real)",
  () => {
    let appPool: Pool;
    let appDb: Database;
    const runId = crypto.randomUUID().slice(0, 8);
    const origin = "http://localhost:3000";

    async function registerOrg(tag: string) {
      const email = `${tag}-${runId}@stacksign.test`;
      const res = await registerRoute(
        new Request(`${origin}/api/v1/auth/register`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({
            name: `User ${tag}`,
            email,
            password: "Password#3B123",
            organizationName: `Org ${tag}`,
          }),
        }),
      );
      expect(res.status).toBe(201);
      const body = await res.json();
      return {
        email,
        cookie: cookiePairFrom(res),
        userId: body.user.id as string,
        tenantId: body.tenant.id as string,
      };
    }

    beforeAll(async () => {
      process.env.DATABASE_URL = testDatabaseUrl;
      process.env.APP_URL = origin;
      await runMigrations(testMigrationUrl!);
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

    it("mantém NOBYPASSRLS e bloqueia leitura direta de tenant_invitations e api_keys", async () => {
      const rolesRes = await appPool.query<{ rolname: string; rolbypassrls: boolean }>(`
        SELECT rolname, rolbypassrls
        FROM pg_roles
        WHERE rolname IN ('stacksign_app', 'stacksign_auth_lookup')
        ORDER BY rolname
      `);
      expect(rolesRes.rows).toEqual([
        { rolname: "stacksign_app", rolbypassrls: false },
        { rolname: "stacksign_auth_lookup", rolbypassrls: false },
      ]);

      expect(await appDb.select().from(tenantInvitations)).toHaveLength(0);
      expect(await appDb.select().from(apiKeys)).toHaveLength(0);
    });

    it("executa ciclo completo de convites (email verificado, expirado, revogado, uso único e concorrência)", async () => {
      const orgA = await registerOrg("orgA");
      const userB = await registerOrg("userB");

      // Não permite convidar como owner
      const ownerInviteRes = await createInvitationRoute(
        new Request(`${origin}/api/v1/members/invitations`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: orgA.cookie },
          body: JSON.stringify({ email: userB.email, role: "owner" }),
        }),
      );
      expect(ownerInviteRes.status).toBe(400);

      // Cria convite válido para userB como admin
      const inviteRes = await createInvitationRoute(
        new Request(`${origin}/api/v1/members/invitations`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: orgA.cookie },
          body: JSON.stringify({ email: userB.email, role: "admin" }),
        }),
      );
      expect(inviteRes.status).toBe(201);
      const { invitation, rawToken } = await inviteRes.json();
      expect(invitation.role).toBe("admin");

      // Rejeita convite duplicado pendente para o mesmo e-mail e tenant (409)
      const dupInviteRes = await createInvitationRoute(
        new Request(`${origin}/api/v1/members/invitations`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: orgA.cookie },
          body: JSON.stringify({ email: userB.email, role: "member" }),
        }),
      );
      expect(dupInviteRes.status).toBe(409);

      // Rejeita status inválido via CHECK constraint tenant_invitations_status_check
      await expect(
        withTenantTransaction(appDb, orgA.tenantId, async (tx) => {
          await tx.insert(tenantInvitations).values({
            tenantId: orgA.tenantId,
            emailNormalized: `invalid-status-${runId}@stacksign.test`,
            role: "member",
            invitedByUserId: orgA.userId,
            tokenHash: `hash-invalid-${runId}`,
            status: "hacked",
            expiresAt: new Date(Date.now() + 60_000),
          });
        }),
      ).rejects.toThrow();

      // Rejeita aceitação se o usuário NÃO tiver e-mail verificado
      const unverifiedAccept = await acceptInviteRoute(
        new Request(`${origin}/api/v1/invitations/accept`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: userB.cookie },
          body: JSON.stringify({ token: rawToken }),
        }),
      );
      expect(unverifiedAccept.status).toBe(403);

      // Marca emailVerifiedAt apenas no setup de teste para validar os próximos cenários
      await appDb
        .update(users)
        .set({ emailVerifiedAt: new Date() })
        .where(eq(users.id, userB.userId));

      // Rejeita aceitação por usuário com outro e-mail (mesmo verificado)
      const userC = await registerOrg("userC");
      await appDb
        .update(users)
        .set({ emailVerifiedAt: new Date() })
        .where(eq(users.id, userC.userId));
      const wrongEmailAccept = await acceptInviteRoute(
        new Request(`${origin}/api/v1/invitations/accept`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: userC.cookie },
          body: JSON.stringify({ token: rawToken }),
        }),
      );
      expect(wrongEmailAccept.status).toBe(403);

      // Aceitação válida por userB
      const acceptRes = await acceptInviteRoute(
        new Request(`${origin}/api/v1/invitations/accept`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: userB.cookie },
          body: JSON.stringify({ token: rawToken }),
        }),
      );
      expect(acceptRes.status).toBe(200);
      const acceptBody = await acceptRes.json();
      expect(acceptBody.tenantId).toBe(orgA.tenantId);
      expect(acceptBody.role).toBe("admin");

      // Reutilização do mesmo convite falha (409)
      const reuseRes = await acceptInviteRoute(
        new Request(`${origin}/api/v1/invitations/accept`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: userB.cookie },
          body: JSON.stringify({ token: rawToken }),
        }),
      );
      expect(reuseRes.status).toBe(409);

      // Convite expirado falha (409)
      const userD = await registerOrg("userD");
      await appDb.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, userD.userId));
      const expInviteRes = await createInvitationRoute(
        new Request(`${origin}/api/v1/members/invitations`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: orgA.cookie },
          body: JSON.stringify({ email: userD.email, role: "member" }),
        }),
      );
      const expInvite = await expInviteRes.json();
      await withTenantTransaction(appDb, orgA.tenantId, async (tx) => {
        await tx
          .update(tenantInvitations)
          .set({ expiresAt: new Date(Date.now() - 60_000) })
          .where(eq(tenantInvitations.id, expInvite.invitation.id));
      });
      const expAcceptRes = await acceptInviteRoute(
        new Request(`${origin}/api/v1/invitations/accept`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: userD.cookie },
          body: JSON.stringify({ token: expInvite.rawToken }),
        }),
      );
      expect(expAcceptRes.status).toBe(409);

      // Concorrência entre aceitação e revogação: exatamente 1 vence e 1 recebe 409
      const userE = await registerOrg("userE");
      await appDb.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, userE.userId));
      const raceInviteRes = await createInvitationRoute(
        new Request(`${origin}/api/v1/members/invitations`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: orgA.cookie },
          body: JSON.stringify({ email: userE.email, role: "viewer" }),
        }),
      );
      const raceInvite = await raceInviteRes.json();

      const [rAccept, rRevoke] = await Promise.all([
        acceptInviteRoute(
          new Request(`${origin}/api/v1/invitations/accept`, {
            method: "POST",
            headers: { "content-type": "application/json", origin, cookie: userE.cookie },
            body: JSON.stringify({ token: raceInvite.rawToken }),
          }),
        ),
        revokeInvitationRoute(
          new Request(`${origin}/api/v1/members/invitations/${raceInvite.invitation.id}/revoke`, {
            method: "POST",
            headers: { origin, cookie: orgA.cookie },
          }),
          { params: Promise.resolve({ id: raceInvite.invitation.id }) },
        ),
      ]);
      const statuses = [rAccept.status, rRevoke.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);

      // Listagem de convites não expõe token_hash
      const listInvRes = await listInvitationsRoute(
        new Request(`${origin}/api/v1/members/invitations`, {
          method: "GET",
          headers: { cookie: orgA.cookie },
        }),
      );
      expect(listInvRes.status).toBe(200);
      expect(JSON.stringify(await listInvRes.json())).not.toContain("tokenHash");
    });

    it("valida RBAC, escalada de privilégio, proteção concorrente do último owner e troca de tenant", async () => {
      const org1 = await registerOrg("rbac1");
      const user2 = await registerOrg("rbac2");
      await appDb.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, user2.userId));

      // Convida user2 como admin em org1 e aceita
      const invRes = await createInvitationRoute(
        new Request(`${origin}/api/v1/members/invitations`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: org1.cookie },
          body: JSON.stringify({ email: user2.email, role: "admin" }),
        }),
      );
      const inv = await invRes.json();
      await acceptInviteRoute(
        new Request(`${origin}/api/v1/invitations/accept`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: user2.cookie },
          body: JSON.stringify({ token: inv.rawToken }),
        }),
      );

      // user2 lista suas organizações e falha ao tentar trocar para org sem vínculo (preserva sessão anterior)
      const tenantsBefore = await listTenantsRoute(
        new Request(`${origin}/api/v1/tenants`, { method: "GET", headers: { cookie: user2.cookie } }),
      );
      expect(tenantsBefore.status).toBe(200);
      const tenantsBody = await tenantsBefore.json();
      expect(tenantsBody.tenants.map((t: { id: string }) => t.id)).toContain(org1.tenantId);

      const forbiddenSwitch = await switchTenantRoute(
        new Request(`${origin}/api/v1/tenants/switch`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: user2.cookie },
          body: JSON.stringify({ tenantId: crypto.randomUUID() }),
        }),
      );
      expect(forbiddenSwitch.status).toBe(403);
      // Sessão anterior preservada
      expect(
        (await meRoute(new Request(`${origin}/api/v1/auth/me`, { headers: { cookie: user2.cookie } })))
          .status,
      ).toBe(200);

      // Troca válida de tenant para org1 revoga sessão antiga e emite nova sessão
      const switchOk = await switchTenantRoute(
        new Request(`${origin}/api/v1/tenants/switch`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: user2.cookie },
          body: JSON.stringify({ tenantId: org1.tenantId }),
        }),
      );
      expect(switchOk.status).toBe(200);
      const org1AdminCookie = cookiePairFrom(switchOk);

      // Sessão anterior foi revogada
      expect(
        (await meRoute(new Request(`${origin}/api/v1/auth/me`, { headers: { cookie: user2.cookie } })))
          .status,
      ).toBe(401);

      // Lista membros em org1
      const membersRes = await listMembersRoute(
        new Request(`${origin}/api/v1/members`, {
          method: "GET",
          headers: { cookie: org1AdminCookie },
        }),
      );
      expect(membersRes.status).toBe(200);
      const { members } = await membersRes.json();
      const ownerMember = members.find((m: { userId: string }) => m.userId === org1.userId);
      const adminMember = members.find((m: { userId: string }) => m.userId === user2.userId);

      // Admin NÃO pode rebaixar, remover ou se promover a owner (403)
      const adminDemoteOwner = await updateMemberRoute(
        new Request(`${origin}/api/v1/members/${ownerMember.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json", origin, cookie: org1AdminCookie },
          body: JSON.stringify({ role: "member" }),
        }),
        { params: Promise.resolve({ memberId: ownerMember.id }) },
      );
      expect(adminDemoteOwner.status).toBe(403);

      const adminPromoteSelf = await updateMemberRoute(
        new Request(`${origin}/api/v1/members/${adminMember.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json", origin, cookie: org1AdminCookie },
          body: JSON.stringify({ role: "owner" }),
        }),
        { params: Promise.resolve({ memberId: adminMember.id }) },
      );
      expect(adminPromoteSelf.status).toBe(403);

      // Admin pode convidar outro admin, mas NÃO pode alterar/rebaixar/remover esse outro admin
      const user3 = await registerOrg("rbac3");
      await appDb.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, user3.userId));
      const adminInvAdmin = await createInvitationRoute(
        new Request(`${origin}/api/v1/members/invitations`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: org1AdminCookie },
          body: JSON.stringify({ email: user3.email, role: "admin" }),
        }),
      );
      expect(adminInvAdmin.status).toBe(201);
      const adminInvBody = await adminInvAdmin.json();
      await acceptInviteRoute(
        new Request(`${origin}/api/v1/invitations/accept`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: user3.cookie },
          body: JSON.stringify({ token: adminInvBody.rawToken }),
        }),
      );

      const membersWith2Admins = await (
        await listMembersRoute(
          new Request(`${origin}/api/v1/members`, {
            method: "GET",
            headers: { cookie: org1.cookie },
          }),
        )
      ).json();
      const secondAdmin = membersWith2Admins.members.find(
        (m: { userId: string }) => m.userId === user3.userId,
      );

      const adminDemoteOtherAdmin = await updateMemberRoute(
        new Request(`${origin}/api/v1/members/${secondAdmin.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json", origin, cookie: org1AdminCookie },
          body: JSON.stringify({ role: "member" }),
        }),
        { params: Promise.resolve({ memberId: secondAdmin.id }) },
      );
      expect(adminDemoteOtherAdmin.status).toBe(403);

      const adminRemoveOtherAdmin = await removeMemberRoute(
        new Request(`${origin}/api/v1/members/${secondAdmin.id}`, {
          method: "DELETE",
          headers: { origin, cookie: org1AdminCookie },
        }),
        { params: Promise.resolve({ memberId: secondAdmin.id }) },
      );
      expect(adminRemoveOtherAdmin.status).toBe(403);

      // Cenário concorrente com 2 OWNERS: promove secondAdmin a owner e tenta rebaixar/remover os dois ao mesmo tempo
      const promoteSecondOwner = await updateMemberRoute(
        new Request(`${origin}/api/v1/members/${secondAdmin.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json", origin, cookie: org1.cookie },
          body: JSON.stringify({ role: "owner" }),
        }),
        { params: Promise.resolve({ memberId: secondAdmin.id }) },
      );
      expect(promoteSecondOwner.status).toBe(200);

      const [raceOwner1, raceOwner2] = await Promise.all([
        updateMemberRoute(
          new Request(`${origin}/api/v1/members/${ownerMember.id}`, {
            method: "PATCH",
            headers: { "content-type": "application/json", origin, cookie: org1.cookie },
            body: JSON.stringify({ role: "admin" }),
          }),
          { params: Promise.resolve({ memberId: ownerMember.id }) },
        ),
        removeMemberRoute(
          new Request(`${origin}/api/v1/members/${secondAdmin.id}`, {
            method: "DELETE",
            headers: { origin, cookie: org1.cookie },
          }),
          { params: Promise.resolve({ memberId: secondAdmin.id }) },
        ),
      ]);
      // Exatamente 1 pode suceder (200) e 1 deve falhar (409) para preservar pelo menos 1 owner ativo
      expect([raceOwner1.status, raceOwner2.status].sort((a, b) => a - b)).toEqual([200, 409]);

      const afterRaceMembers = await (
        await listMembersRoute(
          new Request(`${origin}/api/v1/members`, {
            method: "GET",
            headers: { cookie: org1.cookie },
          }),
        )
      ).json();
      const remainingOwners = afterRaceMembers.members.filter(
        (m: { role: string; status: string }) => m.role === "owner" && m.status === "active",
      );
      expect(remainingOwners).toHaveLength(1);

      // Garante que ownerMember volta a ser owner para o restante do teste se foi rebaixado
      if (raceOwner1.status === 200) {
        const switchToSecond = await switchTenantRoute(
          new Request(`${origin}/api/v1/tenants/switch`, {
            method: "POST",
            headers: { "content-type": "application/json", origin, cookie: user3.cookie },
            body: JSON.stringify({ tenantId: org1.tenantId }),
          }),
        );
        const secondOwnerCookie = cookiePairFrom(switchToSecond);
        await updateMemberRoute(
          new Request(`${origin}/api/v1/members/${ownerMember.id}`, {
            method: "PATCH",
            headers: { "content-type": "application/json", origin, cookie: secondOwnerCookie },
            body: JSON.stringify({ role: "owner" }),
          }),
          { params: Promise.resolve({ memberId: ownerMember.id }) },
        );
        await removeMemberRoute(
          new Request(`${origin}/api/v1/members/${secondAdmin.id}`, {
            method: "DELETE",
            headers: { origin, cookie: org1.cookie },
          }),
          { params: Promise.resolve({ memberId: secondAdmin.id }) },
        );
      }

      // Owner rebaixa admin para viewer -> viewer NÃO pode convidar nem criar API key (403)
      const ownerDemotes = await updateMemberRoute(
        new Request(`${origin}/api/v1/members/${adminMember.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json", origin, cookie: org1.cookie },
          body: JSON.stringify({ role: "viewer" }),
        }),
        { params: Promise.resolve({ memberId: adminMember.id }) },
      );
      expect(ownerDemotes.status).toBe(200);

      const viewerInvite = await createInvitationRoute(
        new Request(`${origin}/api/v1/members/invitations`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: org1AdminCookie },
          body: JSON.stringify({ email: `x-${runId}@stacksign.test`, role: "member" }),
        }),
      );
      expect(viewerInvite.status).toBe(403);

      // Proteção concorrente do último owner: duas tentativas simultâneas de rebaixar/remover o único owner
      const [demoteLast, removeLast] = await Promise.all([
        updateMemberRoute(
          new Request(`${origin}/api/v1/members/${ownerMember.id}`, {
            method: "PATCH",
            headers: { "content-type": "application/json", origin, cookie: org1.cookie },
            body: JSON.stringify({ role: "admin" }),
          }),
          { params: Promise.resolve({ memberId: ownerMember.id }) },
        ),
        removeMemberRoute(
          new Request(`${origin}/api/v1/members/${ownerMember.id}`, {
            method: "DELETE",
            headers: { origin, cookie: org1.cookie },
          }),
          { params: Promise.resolve({ memberId: ownerMember.id }) },
        ),
      ]);
      expect(demoteLast.status).toBe(409);
      expect(removeLast.status).toBe(409);

      // Owner remove viewer e auditoria registra operações
      const removeViewer = await removeMemberRoute(
        new Request(`${origin}/api/v1/members/${adminMember.id}`, {
          method: "DELETE",
          headers: { origin, cookie: org1.cookie },
        }),
        { params: Promise.resolve({ memberId: adminMember.id }) },
      );
      expect(removeViewer.status).toBe(200);

      // Sessão do membro removido foi revogada
      expect(
        (await meRoute(new Request(`${origin}/api/v1/auth/me`, { headers: { cookie: org1AdminCookie } })))
          .status,
      ).toBe(401);
    });

    it("valida API Keys (criação, segredo único, escopo, revogação e isolamento cross-tenant)", async () => {
      const orgX = await registerOrg("keyX");
      const orgY = await registerOrg("keyY");

      // Cria API Key em orgX com escopo apenas members:read
      const createRes = await createApiKeyRoute(
        new Request(`${origin}/api/v1/api-keys`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: orgX.cookie },
          body: JSON.stringify({ name: "Integração Leitura", scopes: ["members:read"] }),
        }),
      );
      expect(createRes.status).toBe(201);
      const { apiKey, secretKey } = await createRes.json();
      expect(secretKey).toMatch(/^stk_[a-f0-9]{8}_/);
      expect(apiKey.keyPrefix).toMatch(/^stk_[a-f0-9]{8}$/);

      // Listagem nunca retorna secretKey nem secretHash
      const listRes = await listApiKeysRoute(
        new Request(`${origin}/api/v1/api-keys`, {
          method: "GET",
          headers: { cookie: orgX.cookie },
        }),
      );
      expect(listRes.status).toBe(200);
      const listBody = await listRes.json();
      expect(JSON.stringify(listBody)).not.toContain(secretKey);
      expect(JSON.stringify(listBody)).not.toContain("secretHash");

      // Autentica em /members (escopo members:read -> 200 e retorna apenas membros de orgX)
      const membersOk = await listMembersRoute(
        new Request(`${origin}/api/v1/members`, {
          method: "GET",
          headers: { authorization: `Bearer ${secretKey}` },
        }),
      );
      expect(membersOk.status).toBe(200);
      const membersData = await membersOk.json();
      expect(membersData.members.map((m: { userId: string }) => m.userId)).toEqual([orgX.userId]);
      expect(membersData.members.map((m: { userId: string }) => m.userId)).not.toContain(orgY.userId);

      // Escopo insuficiente em /api-keys (exige api_keys:read -> 403)
      const scopeDenied = await listApiKeysRoute(
        new Request(`${origin}/api/v1/api-keys`, {
          method: "GET",
          headers: { authorization: `Bearer ${secretKey}` },
        }),
      );
      expect(scopeDenied.status).toBe(403);

      // OrgY não consegue revogar chave de OrgX (404 pelo RLS)
      const crossRevoke = await revokeApiKeyRoute(
        new Request(`${origin}/api/v1/api-keys/${apiKey.id}/revoke`, {
          method: "POST",
          headers: { origin, cookie: orgY.cookie },
        }),
        { params: Promise.resolve({ id: apiKey.id }) },
      );
      expect(crossRevoke.status).toBe(404);

      // OrgX revoga a chave -> uso imediato falha com 401
      const revokeOk = await revokeApiKeyRoute(
        new Request(`${origin}/api/v1/api-keys/${apiKey.id}/revoke`, {
          method: "POST",
          headers: { origin, cookie: orgX.cookie },
        }),
        { params: Promise.resolve({ id: apiKey.id }) },
      );
      expect(revokeOk.status).toBe(200);

      const afterRevoke = await listMembersRoute(
        new Request(`${origin}/api/v1/members`, {
          method: "GET",
          headers: { authorization: `Bearer ${secretKey}` },
        }),
      );
      expect(afterRevoke.status).toBe(401);

      // Auditoria gravou api_key.created e api_key.revoked sem vazar o segredo
      await withTenantTransaction(appDb, orgX.tenantId, async (tx) => {
        const [keyRow] = await tx.select().from(apiKeys).where(eq(apiKeys.id, apiKey.id));
        expect(keyRow?.lastUsedAt).not.toBeNull();

        const events = await tx.select().from(auditEvents);
        expect(events.some((e) => e.eventType === "api_key.created")).toBe(true);
        expect(events.some((e) => e.eventType === "api_key.revoked")).toBe(true);
        expect(JSON.stringify(events)).not.toContain(secretKey);
      });

      // Escopo desconhecido rejeitado na criação (400)
      const unknownScopeRes = await createApiKeyRoute(
        new Request(`${origin}/api/v1/api-keys`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: orgX.cookie },
          body: JSON.stringify({ name: "Escopo Inválido", scopes: ["admin:all"] }),
        }),
      );
      expect(unknownScopeRes.status).toBe(400);

      // API Key expirada é rejeitada com 401
      const expKeyRes = await createApiKeyRoute(
        new Request(`${origin}/api/v1/api-keys`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: orgX.cookie },
          body: JSON.stringify({ name: "Chave Expirada", scopes: ["members:read"] }),
        }),
      );
      const expKeyBody = await expKeyRes.json();
      await withTenantTransaction(appDb, orgX.tenantId, async (tx) => {
        await tx
          .update(apiKeys)
          .set({ expiresAt: new Date(Date.now() - 60_000) })
          .where(eq(apiKeys.id, expKeyBody.apiKey.id));
      });
      const expiredAuth = await listMembersRoute(
        new Request(`${origin}/api/v1/members`, {
          method: "GET",
          headers: { authorization: `Bearer ${expKeyBody.secretKey}` },
        }),
      );
      expect(expiredAuth.status).toBe(401);

      // Rate limit em tentativas inválidas de API Key bloqueia com 429
      const keyBurst = await Promise.all(
        Array.from({ length: 6 }, () =>
          listMembersRoute(
            new Request(`${origin}/api/v1/members`, {
              method: "GET",
              headers: {
                authorization: "Bearer stk_00000000_invalid_key_burst_1234567890123456",
                "x-forwarded-for": "203.0.113.77",
              },
            }),
          ),
        ),
      );
      expect(keyBurst.some((r) => r.status === 429)).toBe(true);

      // GUCs de lookup continuam limpas
      const gucState = await appPool.query<{ inv: string | null; key: string | null }>(`
        SELECT NULLIF(current_setting('app.lookup_invite_token_hash', true), '') AS inv,
               NULLIF(current_setting('app.lookup_api_key_hash', true), '') AS key
      `);
      expect(gucState.rows[0]?.inv).toBeNull();
      expect(gucState.rows[0]?.key).toBeNull();
    });
  },
);
