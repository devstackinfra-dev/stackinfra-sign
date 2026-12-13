import crypto from "node:crypto";
import { Readable } from "node:stream";
import { eq } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as createApiKeyRoute } from "@/app/api/v1/api-keys/route";
import { POST as registerRoute } from "@/app/api/v1/auth/register/route";
import { GET as downloadDocumentRoute } from "@/app/api/v1/documents/[id]/download/route";
import { POST as reconcileDocumentsRoute } from "@/app/api/v1/documents/reconcile/route";
import { POST as retryDocumentRoute } from "@/app/api/v1/documents/[id]/retry/route";
import {
  DELETE as deleteDocumentRoute,
  GET as getDocumentRoute,
} from "@/app/api/v1/documents/[id]/route";
import {
  GET as listDocumentsRoute,
  POST as uploadDocumentRoute,
} from "@/app/api/v1/documents/route";
import { POST as acceptInviteRoute } from "@/app/api/v1/invitations/accept/route";
import { POST as createInvitationRoute } from "@/app/api/v1/members/invitations/route";
import {
  auditEvents,
  closeDb,
  createDatabasePool,
  createDrizzleClient,
  type Database,
  documents,
  users,
  withTenantTransaction,
} from "@/infrastructure/database";
import { runMigrations } from "@/infrastructure/database/migrate";
import {
  type HeadObjectResult,
  type ListedStorageObject,
  type PutObjectInput,
  setStorageProviderForTests,
  type StorageProvider,
} from "@/infrastructure/storage";
import { reconcileTenantDocuments, uploadDocumentFromStream } from "@/modules/documents";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const testMigrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

class FakePrivateR2Storage implements StorageProvider {
  readonly providerName = "cloudflare_r2";
  readonly objects = new Map<string, Buffer>();
  failNextPut = false;
  corruptNextRead = false;
  failNextDelete = false;
  failNextSignedUrl = false;
  putDelayMs = 0;
  onPutStart: ((objectKey: string) => Promise<void>) | null = null;

  async putObject(input: PutObjectInput): Promise<void> {
    if (this.putDelayMs > 0) {
      await new Promise((r) => setTimeout(r, this.putDelayMs));
    }
    if (this.onPutStart) {
      const hook = this.onPutStart;
      this.onPutStart = null;
      await hook(input.objectKey);
    }
    if (this.failNextPut) {
      this.failNextPut = false;
      throw new Error("Simulated R2 outage");
    }
    const chunks: Buffer[] = [];
    if (Buffer.isBuffer(input.body)) {
      chunks.push(input.body);
    } else {
      for await (const chunk of input.body) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
    }
    this.objects.set(input.objectKey, Buffer.concat(chunks));
  }

  async headObject(objectKey: string): Promise<HeadObjectResult> {
    const buf = this.objects.get(objectKey);
    return buf ? { exists: true, contentLength: buf.length } : { exists: false };
  }

  async getObjectStream(objectKey: string): Promise<Readable> {
    const buf = this.objects.get(objectKey);
    if (!buf) throw new Error("Object not found");
    if (this.corruptNextRead) {
      this.corruptNextRead = false;
      return Readable.from([Buffer.from("CORRUPTED_BYTES")]);
    }
    return Readable.from([buf]);
  }

  async getSignedDownloadUrl(
    objectKey: string,
    ttlSeconds: number,
    downloadFilename: string,
  ): Promise<string> {
    if (this.failNextSignedUrl) {
      this.failNextSignedUrl = false;
      throw new Error("Simulated R2 presigner error");
    }
    return `https://private-r2.invalid/${encodeURIComponent(objectKey)}?X-Amz-Expires=${ttlSeconds}&filename=${encodeURIComponent(downloadFilename)}`;
  }

  async deleteObject(objectKey: string): Promise<void> {
    if (this.failNextDelete) {
      this.failNextDelete = false;
      throw new Error("Simulated R2 delete error");
    }
    this.objects.delete(objectKey);
  }

  async listObjects(prefix: string): Promise<ListedStorageObject[]> {
    const result: ListedStorageObject[] = [];
    for (const [key, buf] of this.objects.entries()) {
      if (key.startsWith(prefix)) {
        result.push({ objectKey: key, sizeBytes: buf.length });
      }
    }
    return result;
  }
}

async function createSamplePdfBuffer(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([300, 300]);
  return Buffer.from(await doc.save());
}

function buildMultipartRequest(
  url: string,
  filename: string,
  bytes: Buffer,
  headers: Record<string, string>,
): Request {
  const boundary = `----StackSignBoundary${crypto.randomBytes(6).toString("hex")}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/pdf\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const body = Buffer.concat([head, bytes, tail]);

  return new Request(url, {
    method: "POST",
    headers: {
      ...headers,
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    body,
  });
}

describe.skipIf(!testDatabaseUrl || !testMigrationUrl)(
  "Etapa 3C — Storage R2, Validação PDF, Integridade, RLS e Reconciliação (PostgreSQL 16 real)",
  () => {
    let appPool: Pool;
    let appDb: Database;
    const fakeStorage = new FakePrivateR2Storage();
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
            password: "Password#3C123",
            organizationName: `Org ${tag}`,
          }),
        }),
      );
      expect(res.status).toBe(201);
      const body = await res.json();
      const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
      return {
        email,
        cookie,
        userId: body.user.id as string,
        tenantId: body.tenant.id as string,
      };
    }

    beforeAll(async () => {
      process.env.DATABASE_URL = testDatabaseUrl;
      process.env.APP_URL = origin;
      setStorageProviderForTests(fakeStorage);
      await runMigrations(testMigrationUrl!);
      await runMigrations(testMigrationUrl!);
      appPool = createDatabasePool(testDatabaseUrl!);
      appDb = createDrizzleClient(appPool);
    });

    afterAll(async () => {
      setStorageProviderForTests(null);
      await closeDb();
      if (appPool) {
        await appPool.end();
      }
    });

    it("mantém FORCE RLS em documents e idempotency_keys", async () => {
      const rlsRes = await appPool.query<{
        relname: string;
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>(`
        SELECT relname, relrowsecurity, relforcerowsecurity
        FROM pg_class
        WHERE relname IN ('documents', 'idempotency_keys')
        ORDER BY relname
      `);
      expect(rlsRes.rows).toEqual([
        { relname: "documents", relrowsecurity: true, relforcerowsecurity: true },
        { relname: "idempotency_keys", relrowsecurity: true, relforcerowsecurity: true },
      ]);

      expect(await appDb.select().from(documents)).toHaveLength(0);
    });

    it("realiza upload streaming de PDF válido, valida SHA-256, Idempotency-Key, download e soft-delete", async () => {
      const orgA = await registerOrg("docA");
      const orgB = await registerOrg("docB");
      const pdfBytes = await createSamplePdfBuffer();
      const expectedSha = crypto.createHash("sha256").update(pdfBytes).digest("hex");

      const idemKey = `idem-${runId}`;
      const uploadRes = await uploadDocumentRoute(
        buildMultipartRequest(`${origin}/api/v1/documents`, "contrato.pdf", pdfBytes, {
          origin,
          cookie: orgA.cookie,
          "idempotency-key": idemKey,
        }),
      );
      expect(uploadRes.status).toBe(201);
      const { document: docA } = await uploadDocumentRoute(
        buildMultipartRequest(`${origin}/api/v1/documents`, "contrato.pdf", pdfBytes, {
          origin,
          cookie: orgA.cookie,
          "idempotency-key": idemKey,
        }),
      ).then((r) => r.json());

      expect(docA.status).toBe("available");
      expect(docA.sha256Hash).toBe(expectedSha);
      expect(docA.sizeBytes).toBe(pdfBytes.length);

      // Idempotency-Key com arquivo diferente -> 409 IDEMPOTENCY_CONFLICT
      const otherPdf = Buffer.concat([pdfBytes, Buffer.from("\n")]);
      const conflictRes = await uploadDocumentRoute(
        buildMultipartRequest(`${origin}/api/v1/documents`, "contrato.pdf", otherPdf, {
          origin,
          cookie: orgA.cookie,
          "idempotency-key": idemKey,
        }),
      );
      expect(conflictRes.status).toBe(409);

      // Download autorizado retorna URL pré-assinada curta e NÃO a grava na auditoria
      const dlRes = await downloadDocumentRoute(
        new Request(`${origin}/api/v1/documents/${docA.id}/download`, {
          method: "GET",
          headers: { cookie: orgA.cookie },
        }),
        { params: Promise.resolve({ id: docA.id }) },
      );
      expect(dlRes.status).toBe(200);
      const dlBody = await dlRes.json();
      expect(dlBody.downloadUrl).toContain("X-Amz-Expires=120");

      // Isolamento cross-tenant: OrgB não lista, não consulta, não baixa e não exclui docA
      const listB = await listDocumentsRoute(
        new Request(`${origin}/api/v1/documents`, { headers: { cookie: orgB.cookie } }),
      );
      expect((await listB.json()).documents).toHaveLength(0);

      expect(
        (
          await getDocumentRoute(
            new Request(`${origin}/api/v1/documents/${docA.id}`, {
              headers: { cookie: orgB.cookie },
            }),
            { params: Promise.resolve({ id: docA.id }) },
          )
        ).status,
      ).toBe(404);

      expect(
        (
          await downloadDocumentRoute(
            new Request(`${origin}/api/v1/documents/${docA.id}/download`, {
              headers: { cookie: orgB.cookie },
            }),
            { params: Promise.resolve({ id: docA.id }) },
          )
        ).status,
      ).toBe(404);

      // Soft delete -> download subsequente retorna 409 STATE_CONFLICT
      const delRes = await deleteDocumentRoute(
        new Request(`${origin}/api/v1/documents/${docA.id}`, {
          method: "DELETE",
          headers: { origin, cookie: orgA.cookie },
        }),
        { params: Promise.resolve({ id: docA.id }) },
      );
      expect(delRes.status).toBe(200);
      expect((await delRes.json()).document.status).toBe("deleted");

      const dlAfterDelete = await downloadDocumentRoute(
        new Request(`${origin}/api/v1/documents/${docA.id}/download`, {
          headers: { cookie: orgA.cookie },
        }),
        { params: Promise.resolve({ id: docA.id }) },
      );
      expect(dlAfterDelete.status).toBe(409);

      // Auditoria gravada sem URL assinada
      await withTenantTransaction(appDb, orgA.tenantId, async (tx) => {
        const events = await tx.select().from(auditEvents);
        const types = events.map((e) => e.eventType);
        expect(types).toContain("document.upload_started");
        expect(types).toContain("document.upload_completed");
        expect(types).toContain("document.downloaded");
        expect(types).toContain("document.delete_requested");
        expect(types).toContain("document.deleted");
        expect(JSON.stringify(events)).not.toContain(dlBody.downloadUrl);
      });
    });

    it("rejeita falso .pdf, excesso de tamanho, falha R2, divergência de hash e valida retry + reconciliação", async () => {
      const org = await registerOrg("docFail");
      const pdfBytes = await createSamplePdfBuffer();

      // 1. Arquivo renomeado para .pdf, mas inválido -> 400 e não persiste objeto no storage
      const objectsBefore = fakeStorage.objects.size;
      const fakeRes = await uploadDocumentRoute(
        buildMultipartRequest(`${origin}/api/v1/documents`, "malware.pdf", Buffer.from("MZ_FAKE"), {
          origin,
          cookie: org.cookie,
        }),
      );
      expect(fakeRes.status).toBe(400);
      expect(fakeStorage.objects.size).toBe(objectsBefore);

      // 2. Excesso de tamanho durante o streaming -> 413
      process.env.DOCUMENT_MAX_SIZE_BYTES = "1024";
      try {
        const oversizedRes = await uploadDocumentRoute(
          buildMultipartRequest(
            `${origin}/api/v1/documents`,
            "grande.pdf",
            Buffer.concat([pdfBytes, Buffer.alloc(2048, 0x20)]),
            { origin, cookie: org.cookie },
          ),
        );
        expect(oversizedRes.status).toBe(413);
      } finally {
        delete process.env.DOCUMENT_MAX_SIZE_BYTES;
      }

      // 3. Falha no R2 -> 502, status failed no DB -> retry recupera para available
      fakeStorage.failNextPut = true;
      const r2FailRes = await uploadDocumentRoute(
        buildMultipartRequest(`${origin}/api/v1/documents`, "retry.pdf", pdfBytes, {
          origin,
          cookie: org.cookie,
        }),
      );
      expect(r2FailRes.status).toBe(502);

      const failedDocs = (
        await (
          await listDocumentsRoute(
            new Request(`${origin}/api/v1/documents`, { headers: { cookie: org.cookie } }),
          )
        ).json()
      ).documents;
      const failedDoc = failedDocs[0];
      expect(failedDoc.status).toBe("failed");

      // Documento failed não pode ser baixado (409)
      expect(
        (
          await downloadDocumentRoute(
            new Request(`${origin}/api/v1/documents/${failedDoc.id}/download`, {
              headers: { cookie: org.cookie },
            }),
            { params: Promise.resolve({ id: failedDoc.id }) },
          )
        ).status,
      ).toBe(409);

      // Retry bem-sucedido cria novo documento available
      const retryRes = await retryDocumentRoute(
        buildMultipartRequest(`${origin}/api/v1/documents/${failedDoc.id}/retry`, "retry.pdf", pdfBytes, {
          origin,
          cookie: org.cookie,
        }),
        { params: Promise.resolve({ id: failedDoc.id }) },
      );
      expect(retryRes.status).toBe(201);
      expect((await retryRes.json()).document.status).toBe("available");

      // 4. Divergência de hash após leitura no R2 -> 422 e remove objeto corrompido
      fakeStorage.corruptNextRead = true;
      const corruptRes = await uploadDocumentRoute(
        buildMultipartRequest(`${origin}/api/v1/documents`, "corrupt.pdf", pdfBytes, {
          origin,
          cookie: org.cookie,
        }),
      );
      expect(corruptRes.status).toBe(422);

      // 5. Reconciliação remove objeto órfão e marca registro pendente antigo como failed
      const orphanKey = `tenants/${org.tenantId}/original/orphan-${runId}.pdf`;
      fakeStorage.objects.set(orphanKey, Buffer.from("ORPHAN"));
      const staleId = crypto.randomUUID();
      await withTenantTransaction(appDb, org.tenantId, async (tx) => {
        await tx.insert(documents).values({
          id: staleId,
          tenantId: org.tenantId,
          originalFilename: "stale.pdf",
          objectKey: `tenants/${org.tenantId}/original/${staleId}.pdf`,
          contentType: "application/pdf",
          sizeBytes: 100,
          status: "upload_pending",
          uploadedByUserId: org.userId,
          createdAt: new Date(Date.now() - 60 * 60 * 1000),
        });
      });

      const rec = await reconcileTenantDocuments(appDb, fakeStorage, org.tenantId, 15);
      expect(rec.markedFailedIds).toContain(staleId);
      expect(rec.orphanObjectKeysRemoved).toContain(orphanKey);
      expect(fakeStorage.objects.has(orphanKey)).toBe(false);
    });

    it("aplica permissões RBAC (viewer) e escopos de API Key (documents:read vs documents:write)", async () => {
      const org = await registerOrg("docAuth");
      const viewer = await registerOrg("docViewer");
      await appDb
        .update(users)
        .set({ emailVerifiedAt: new Date() })
        .where(eq(users.id, viewer.userId));

      const invRes = await createInvitationRoute(
        new Request(`${origin}/api/v1/members/invitations`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: org.cookie },
          body: JSON.stringify({ email: viewer.email, role: "viewer" }),
        }),
      );
      const inv = await invRes.json();
      await acceptInviteRoute(
        new Request(`${origin}/api/v1/invitations/accept`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: viewer.cookie },
          body: JSON.stringify({ token: inv.rawToken }),
        }),
      );

      // Viewer não pode fazer upload (403)
      const pdfBytes = await createSamplePdfBuffer();
      const { POST: switchRoute } = await import("@/app/api/v1/tenants/switch/route");
      const switched = await switchRoute(
        new Request(`${origin}/api/v1/tenants/switch`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: viewer.cookie },
          body: JSON.stringify({ tenantId: org.tenantId }),
        }),
      );
      const viewerOrgCookie = switched.headers.get("set-cookie")!.split(";")[0]!;

      const viewerUpload = await uploadDocumentRoute(
        buildMultipartRequest(`${origin}/api/v1/documents`, "viewer.pdf", pdfBytes, {
          origin,
          cookie: viewerOrgCookie,
        }),
      );
      expect(viewerUpload.status).toBe(403);

      // API Key com apenas documents:read -> lista (200), mas falha no upload (403)
      const readKeyRes = await createApiKeyRoute(
        new Request(`${origin}/api/v1/api-keys`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: org.cookie },
          body: JSON.stringify({ name: "Leitura Docs", scopes: ["documents:read"] }),
        }),
      );
      const readKey = (await readKeyRes.json()).secretKey as string;

      expect(
        (
          await listDocumentsRoute(
            new Request(`${origin}/api/v1/documents`, {
              headers: { authorization: `Bearer ${readKey}` },
            }),
          )
        ).status,
      ).toBe(200);

      expect(
        (
          await uploadDocumentRoute(
            buildMultipartRequest(`${origin}/api/v1/documents`, "key.pdf", pdfBytes, {
              authorization: `Bearer ${readKey}`,
            }),
          )
        ).status,
      ).toBe(403);

      // API Key com documents:write -> upload permitido (201)
      const writeKeyRes = await createApiKeyRoute(
        new Request(`${origin}/api/v1/api-keys`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie: org.cookie },
          body: JSON.stringify({ name: "Escrita Docs", scopes: ["documents:write"] }),
        }),
      );
      const writeKey = (await writeKeyRes.json()).secretKey as string;

      const writeUpload = await uploadDocumentRoute(
        buildMultipartRequest(`${origin}/api/v1/documents`, "key-write.pdf", pdfBytes, {
          authorization: `Bearer ${writeKey}`,
        }),
      );
      expect(writeUpload.status).toBe(201);
    });

    it("serializa requisições simultâneas com mesma Idempotency-Key e rejeita envelopeId inválido", async () => {
      const org = await registerOrg("idemp-concurrent");
      const pdfBytes = await createSamplePdfBuffer();
      const concurrentKey = `idem-race-${runId}`;

      // 1. Duas requisições simultâneas com a mesma Idempotency-Key e mesmo PDF
      const [res1, res2] = await Promise.all([
        uploadDocumentRoute(
          buildMultipartRequest(`${origin}/api/v1/documents`, "race.pdf", pdfBytes, {
            origin,
            cookie: org.cookie,
            "idempotency-key": concurrentKey,
          }),
        ),
        uploadDocumentRoute(
          buildMultipartRequest(`${origin}/api/v1/documents`, "race.pdf", pdfBytes, {
            origin,
            cookie: org.cookie,
            "idempotency-key": concurrentKey,
          }),
        ),
      ]);

      expect(res1.status).toBe(201);
      expect(res2.status).toBe(201);
      const body1 = await res1.json();
      const body2 = await res2.json();
      expect(body1.document.id).toBe(body2.document.id);

      // 2. Mesma Idempotency-Key simultânea com payloads diferentes -> 201 e 409
      const diffKey = `idem-diff-${runId}`;
      const [diff1, diff2] = await Promise.all([
        uploadDocumentRoute(
          buildMultipartRequest(`${origin}/api/v1/documents`, "a.pdf", pdfBytes, {
            origin,
            cookie: org.cookie,
            "idempotency-key": diffKey,
          }),
        ),
        uploadDocumentRoute(
          buildMultipartRequest(`${origin}/api/v1/documents`, "b.pdf", pdfBytes, {
            origin,
            cookie: org.cookie,
            "idempotency-key": diffKey,
          }),
        ),
      ]);
      const statuses = [diff1.status, diff2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409]);

      // 3. envelopeId inválido (via application/pdf) deve retornar 400 VALIDATION_ERROR (nunca 500)
      const invalidEnvRes = await uploadDocumentRoute(
        new Request(`${origin}/api/v1/documents`, {
          method: "POST",
          headers: {
            origin,
            cookie: org.cookie,
            "content-type": "application/pdf",
            "x-document-filename": "invalid-env.pdf",
            "x-envelope-id": "not-a-uuid",
          },
          body: new Uint8Array(pdfBytes),
        }),
      );
      expect(invalidEnvRes.status).toBe(400);
    });

    it("protege contra exclusão/reconciliação concorrente, timeout R2, retry com chave reutilizada e acesso cruzado em DELETE/retry", async () => {
      const orgA = await registerOrg("conc-a");
      const orgB = await registerOrg("conc-b");
      const pdfBytes = await createSamplePdfBuffer();

      // 1. Upload normal com Idempotency-Key + retry usando a MESMA Idempotency-Key
      const sharedIdemKey = `shared-idem-${runId}`;
      const normalUpload = await uploadDocumentRoute(
        buildMultipartRequest(`${origin}/api/v1/documents`, "normal.pdf", pdfBytes, {
          origin,
          cookie: orgA.cookie,
          "idempotency-key": sharedIdemKey,
        }),
      );
      expect(normalUpload.status).toBe(201);
      const normalDocId = (await normalUpload.json()).document.id as string;

      // Acesso cruzado de orgB em DELETE e retry do documento de orgA -> 404
      expect(
        (
          await deleteDocumentRoute(
            new Request(`${origin}/api/v1/documents/${normalDocId}`, {
              method: "DELETE",
              headers: { origin, cookie: orgB.cookie },
            }),
            { params: Promise.resolve({ id: normalDocId }) },
          )
        ).status,
      ).toBe(404);

      expect(
        (
          await retryDocumentRoute(
            buildMultipartRequest(`${origin}/api/v1/documents/${normalDocId}/retry`, "x.pdf", pdfBytes, {
              origin,
              cookie: orgB.cookie,
            }),
            { params: Promise.resolve({ id: normalDocId }) },
          )
        ).status,
      ).toBe(404);

      // Cria documento failed para testar retry com a mesma sharedIdemKey
      fakeStorage.failNextPut = true;
      const failRes = await uploadDocumentRoute(
        buildMultipartRequest(`${origin}/api/v1/documents`, "to-retry.pdf", pdfBytes, {
          origin,
          cookie: orgA.cookie,
        }),
      );
      expect(failRes.status).toBe(502);
      const [failedDoc] = await withTenantTransaction(appDb, orgA.tenantId, async (tx) =>
        tx.select().from(documents).where(eq(documents.originalFilename, "to-retry.pdf")),
      );
      expect(failedDoc).toBeTruthy();

      const retrySameKey = await retryDocumentRoute(
        buildMultipartRequest(`${origin}/api/v1/documents/${failedDoc!.id}/retry`, "retried.pdf", pdfBytes, {
          origin,
          cookie: orgA.cookie,
          "idempotency-key": sharedIdemKey,
        }),
        { params: Promise.resolve({ id: failedDoc!.id }) },
      );
      expect(retrySameKey.status).toBe(201);
      const retriedBody = await retrySameKey.json();
      expect(retriedBody.document.id).not.toBe(normalDocId);

      // 2. Exclusão concorrente durante upload (putObject em andamento) -> upload aborta com 409 e não vira available
      fakeStorage.onPutStart = async (objectKey) => {
        const [inFlightDoc] = await withTenantTransaction(appDb, orgA.tenantId, async (tx) =>
          tx.select().from(documents).where(eq(documents.objectKey, objectKey)),
        );
        expect(inFlightDoc?.status).toBe("uploading");

        // Reconciliação concorrente NÃO deve marcar upload ativo (createdAt recente) como failed
        const activeReconcile = await reconcileDocumentsRoute(
          new Request(`${origin}/api/v1/documents/reconcile`, {
            method: "POST",
            headers: { "content-type": "application/json", origin, cookie: orgA.cookie },
            body: JSON.stringify({ staleThresholdMinutes: 15 }),
          }),
        );
        expect(activeReconcile.status).toBe(200);
        const recJson = await activeReconcile.json();
        expect(recJson.reconciliation.markedFailedIds).not.toContain(inFlightDoc!.id);

        // DELETE concorrente marca o documento como deleted durante o upload
        const delRes = await deleteDocumentRoute(
          new Request(`${origin}/api/v1/documents/${inFlightDoc!.id}`, {
            method: "DELETE",
            headers: { origin, cookie: orgA.cookie },
          }),
          { params: Promise.resolve({ id: inFlightDoc!.id }) },
        );
        expect(delRes.status).toBe(200);
      };

      const raceDeleteUpload = await uploadDocumentRoute(
        buildMultipartRequest(`${origin}/api/v1/documents`, "race-delete.pdf", pdfBytes, {
          origin,
          cookie: orgA.cookie,
        }),
      );
      expect(raceDeleteUpload.status).toBe(409);

      const [deletedRaceDoc] = await withTenantTransaction(appDb, orgA.tenantId, async (tx) =>
        tx.select().from(documents).where(eq(documents.originalFilename, "race-delete.pdf")),
      );
      expect(deletedRaceDoc?.status).toBe("deleted");
      expect(fakeStorage.objects.has(deletedRaceDoc!.objectKey)).toBe(false);

      // 3. Timeout do storage -> 502 e documento marcado como failed (nunca preso em uploading)
      const prevStorageTimeout = process.env.DOCUMENT_STORAGE_TIMEOUT_MS;
      process.env.DOCUMENT_STORAGE_TIMEOUT_MS = "500";
      fakeStorage.putDelayMs = 700;
      try {
        const timeoutRes = await uploadDocumentRoute(
          buildMultipartRequest(`${origin}/api/v1/documents`, "timeout-r2.pdf", pdfBytes, {
            origin,
            cookie: orgA.cookie,
          }),
        );
        expect(timeoutRes.status).toBe(502);
        const [timedOutDoc] = await withTenantTransaction(appDb, orgA.tenantId, async (tx) =>
          tx.select().from(documents).where(eq(documents.originalFilename, "timeout-r2.pdf")),
        );
        expect(timedOutDoc?.status).toBe("failed");
      } finally {
        fakeStorage.putDelayMs = 0;
        if (prevStorageTimeout === undefined) {
          delete process.env.DOCUMENT_STORAGE_TIMEOUT_MS;
        } else {
          process.env.DOCUMENT_STORAGE_TIMEOUT_MS = prevStorageTimeout;
        }
      }

      // 4. Reconciliação sem auth -> 401; com falha no deleteObject -> contabiliza storageDeleteFailures
      expect(
        (
          await reconcileDocumentsRoute(
            new Request(`${origin}/api/v1/documents/reconcile`, {
              method: "POST",
              headers: { origin },
            }),
          )
        ).status,
      ).toBe(401);

      fakeStorage.objects.set(`tenants/${orgA.tenantId}/original/orphan-err-${runId}.pdf`, Buffer.from("X"));
      fakeStorage.failNextDelete = true;
      const recWithDeleteErr = await reconcileDocumentsRoute(
        new Request(`${origin}/api/v1/documents/reconcile`, {
          method: "POST",
          headers: { origin, cookie: orgA.cookie },
        }),
      );
      expect(recWithDeleteErr.status).toBe(200);
      const recErrJson = await recWithDeleteErr.json();
      expect(recErrJson.reconciliation.storageDeleteFailures).toBeGreaterThanOrEqual(1);

      // 5. Falha na geração da URL assinada NÃO grava document.downloaded; sucesso grava sem vazar URL
      const availUpload = await uploadDocumentRoute(
        buildMultipartRequest(`${origin}/api/v1/documents`, "dl-audit.pdf", pdfBytes, {
          origin,
          cookie: orgA.cookie,
          "idempotency-key": `dl-audit-${runId}`,
        }),
      );
      expect(availUpload.status).toBe(201);
      const availDoc = (await availUpload.json()).document;

      fakeStorage.failNextSignedUrl = true;
      const failedDl = await downloadDocumentRoute(
        new Request(`${origin}/api/v1/documents/${availDoc.id}/download`, {
          headers: { cookie: orgA.cookie },
        }),
        { params: Promise.resolve({ id: availDoc.id }) },
      );
      expect(failedDl.status).toBe(500);

      const eventsAfterFail = await withTenantTransaction(appDb, orgA.tenantId, async (tx) =>
        tx.select().from(auditEvents).where(eq(auditEvents.eventType, "document.downloaded")),
      );
      const docEventsAfterFail = eventsAfterFail.filter(
        (e) => (e.metadataJson as { documentId?: string })?.documentId === availDoc.id,
      );
      expect(docEventsAfterFail.length).toBe(0);

      const okDl = await downloadDocumentRoute(
        new Request(`${origin}/api/v1/documents/${availDoc.id}/download`, {
          headers: { cookie: orgA.cookie },
        }),
        { params: Promise.resolve({ id: availDoc.id }) },
      );
      expect(okDl.status).toBe(200);
      const okDlBody = await okDl.json();
      expect(okDlBody.downloadUrl).toContain("https://private-r2.invalid/");

      const eventsAfterOk = await withTenantTransaction(appDb, orgA.tenantId, async (tx) =>
        tx.select().from(auditEvents).where(eq(auditEvents.eventType, "document.downloaded")),
      );
      const docEventsAfterOk = eventsAfterOk.filter(
        (e) => (e.metadataJson as { documentId?: string })?.documentId === availDoc.id,
      );
      expect(docEventsAfterOk.length).toBe(1);
      expect(JSON.stringify(docEventsAfterOk[0]?.metadataJson)).not.toContain("private-r2.invalid");

      // 6. Reconciliação preserva documentos available e replay idempotente retorna mesmo ID após commit
      const recPreserve = await reconcileDocumentsRoute(
        new Request(`${origin}/api/v1/documents/reconcile`, {
          method: "POST",
          headers: { origin, cookie: orgA.cookie },
        }),
      );
      expect(recPreserve.status).toBe(200);
      const [stillAvailable] = await withTenantTransaction(appDb, orgA.tenantId, async (tx) =>
        tx.select().from(documents).where(eq(documents.id, availDoc.id)),
      );
      expect(stillAvailable?.status).toBe("available");
      expect(fakeStorage.objects.has(stillAvailable!.objectKey)).toBe(true);

      const replayAfterCommit = await uploadDocumentRoute(
        buildMultipartRequest(`${origin}/api/v1/documents`, "dl-audit.pdf", pdfBytes, {
          origin,
          cookie: orgA.cookie,
          "idempotency-key": `dl-audit-${runId}`,
        }),
      );
      expect(replayAfterCommit.status).toBe(201);
      expect((await replayAfterCommit.json()).document.id).toBe(availDoc.id);
    });

    it("trata falha ambígua pós-COMMIT preservando objeto available e mantendo política conservadora quando verificação falha", async () => {
      const org = await registerOrg("ambiguous-commit");
      const pdfBytes = await createSamplePdfBuffer();

      const [memberUser] = await appDb
        .select()
        .from(users)
        .where(eq(users.emailNormalized, org.email));

      const actor = {
        tenantId: org.tenantId,
        actorType: "user" as const,
        actorId: memberUser!.id,
        role: "owner",
        userId: memberUser!.id,
      };

      // Cenário 1: COMMIT efetivado no PostgreSQL seguido de erro de confirmação/conexão
      let afterPut1 = false;
      let interceptedFinal1 = false;
      const storage1: StorageProvider = {
        providerName: fakeStorage.providerName,
        putObject: async (input) => {
          await fakeStorage.putObject(input);
          afterPut1 = true;
        },
        headObject: (k) => fakeStorage.headObject(k),
        getObjectStream: (k) => fakeStorage.getObjectStream(k),
        getSignedDownloadUrl: (k, ttl, fn) => fakeStorage.getSignedDownloadUrl(k, ttl, fn),
        deleteObject: (k) => fakeStorage.deleteObject(k),
        listObjects: (p) => fakeStorage.listObjects(p),
      };

      const dbPostCommitDrop = new Proxy(appDb, {
        get(target, prop, receiver) {
          if (prop === "transaction") {
            return async (...args: Parameters<Database["transaction"]>) => {
              const res = await target.transaction(...args);
              if (afterPut1 && !interceptedFinal1) {
                interceptedFinal1 = true;
                // COMMIT já foi efetivado no PostgreSQL; simula queda de conexão/confirmação
                throw new Error("Simulated post-COMMIT connection drop");
              }
              return res;
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      }) as Database;

      const postCommitKey = `post-commit-${runId}`;
      const objectsBefore1 = fakeStorage.objects.size;
      const res1 = await uploadDocumentFromStream(dbPostCommitDrop, storage1, actor, {
        filename: "post-commit.pdf",
        stream: Readable.from([pdfBytes]),
        idempotencyKey: postCommitKey,
      });

      expect(res1.status).toBe(201);
      expect(res1.document.status).toBe("available");
      expect(fakeStorage.objects.size).toBe(objectsBefore1 + 1);

      const [persisted1] = await withTenantTransaction(appDb, org.tenantId, async (tx) =>
        tx.select().from(documents).where(eq(documents.id, res1.document.id)),
      );
      expect(persisted1?.status).toBe("available");
      expect(fakeStorage.objects.has(persisted1!.objectKey)).toBe(true);

      // Replay subsequente com a mesma Idempotency-Key retorna o mesmo document.id sem duplicar objeto
      const replayRes = await uploadDocumentFromStream(appDb, fakeStorage, actor, {
        filename: "post-commit.pdf",
        stream: Readable.from([pdfBytes]),
        idempotencyKey: postCommitKey,
      });
      expect(replayRes.status).toBe(201);
      expect(replayRes.document.id).toBe(res1.document.id);
      expect(fakeStorage.objects.size).toBe(objectsBefore1 + 1);

      // Cenário 2: Falha na transação final + PostgreSQL indisponível na consulta de verificação (persisted === null)
      let afterPut2 = false;
      let uploadedKey2: string | null = null;
      let postPutTxAttempt = 0;
      const storage2: StorageProvider = {
        providerName: fakeStorage.providerName,
        putObject: async (input) => {
          uploadedKey2 = input.objectKey;
          await fakeStorage.putObject(input);
          afterPut2 = true;
        },
        headObject: (k) => fakeStorage.headObject(k),
        getObjectStream: (k) => fakeStorage.getObjectStream(k),
        getSignedDownloadUrl: (k, ttl, fn) => fakeStorage.getSignedDownloadUrl(k, ttl, fn),
        deleteObject: (k) => fakeStorage.deleteObject(k),
        listObjects: (p) => fakeStorage.listObjects(p),
      };

      const dbUnavailableVerify = new Proxy(appDb, {
        get(target, prop, receiver) {
          if (prop === "transaction") {
            return async (...args: Parameters<Database["transaction"]>) => {
              if (afterPut2) {
                postPutTxAttempt += 1;
                if (postPutTxAttempt === 1) {
                  throw new Error("Simulated DB COMMIT failure");
                }
                throw new Error("Simulated DB unavailable during verification");
              }
              return target.transaction(...args);
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      }) as Database;

      await expect(
        uploadDocumentFromStream(dbUnavailableVerify, storage2, actor, {
          filename: "uncertain-db.pdf",
          stream: Readable.from([pdfBytes]),
        }),
      ).rejects.toThrow("Simulated DB COMMIT failure");

      // Política conservadora: objeto NÃO é apagado do storage quando a verificação falha
      expect(uploadedKey2).toBeTruthy();
      expect(fakeStorage.objects.has(uploadedKey2!)).toBe(true);
    });
  },
);
