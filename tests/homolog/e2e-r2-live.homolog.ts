import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as registerRoute } from "@/app/api/v1/auth/register/route";
import { GET as downloadDocumentRoute } from "@/app/api/v1/documents/[id]/download/route";
import { DELETE as deleteDocumentRoute } from "@/app/api/v1/documents/[id]/route";
import { POST as reconcileDocumentsRoute } from "@/app/api/v1/documents/reconcile/route";
import { POST as uploadDocumentRoute } from "@/app/api/v1/documents/route";
import {
  auditEvents,
  createDatabasePool,
  createDrizzleClient,
  type Database,
  documents,
  withTenantTransaction,
} from "@/infrastructure/database";
import { runMigrations } from "@/infrastructure/database/migrate";
import { getStorageProvider, setStorageProviderForTests } from "@/infrastructure/storage";
import { computeStreamSha256Hex } from "@/modules/documents/pdf-validator";

// Carrega .env local caso exista (em CI os valores vêm dos Secrets via env)
const envPath = path.join(process.cwd(), ".env");
if (fs.existsSync(envPath)) {
  const rawEnv = fs.readFileSync(envPath, "utf8");
  for (const line of rawEnv.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx === -1) continue;
    const k = trimmed.slice(0, idx).trim();
    const v = trimmed.slice(idx + 1).trim();
    if (!(k in process.env)) {
      process.env[k] = v;
    }
  }
}

const testDatabaseUrl = process.env.TEST_DATABASE_URL!;
const testMigrationUrl = process.env.TEST_DATABASE_MIGRATION_URL!;
process.env.DATABASE_URL = testDatabaseUrl;
process.env.DATABASE_MIGRATION_URL = testMigrationUrl;
process.env.APP_URL = process.env.APP_URL || "http://localhost:3000";

async function createSamplePdfBuffer(label: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  page.drawText(label, { x: 20, y: 150, size: 12 });
  return Buffer.from(await doc.save());
}

function buildMultipartRequest(
  url: string,
  filename: string,
  bytes: Buffer,
  headers: Record<string, string>,
): Request {
  const boundary = `----StackSignE2E${crypto.randomBytes(6).toString("hex")}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/pdf\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return new Request(url, {
    method: "POST",
    headers: {
      ...headers,
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    body: Buffer.concat([head, bytes, tail]),
  });
}

describe("Homologação E2E — StackSign + PostgreSQL 16 + R2StorageProvider real", () => {
  let appPool: ReturnType<typeof createDatabasePool>;
  let appDb: Database;
  const runId = crypto.randomUUID().slice(0, 8);
  const origin = "http://localhost:3000";
  const createdKeysToCleanup: string[] = [];

  async function registerOrg(tag: string) {
    const email = `e2e-${tag}-${runId}@stacksign.test`;
    const res = await registerRoute(
      new Request(`${origin}/api/v1/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({
          name: `E2E ${tag}`,
          email,
          password: "StrongPassword!123",
          organizationName: `Org E2E ${tag} ${runId}`,
        }),
      }),
    );
    expect(res.status).toBe(201);
    const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
    const body = await res.json();
    return {
      cookie,
      tenantId: body.tenant.id as string,
      userId: body.user.id as string,
    };
  }

  beforeAll(async () => {
    setStorageProviderForTests(null);
    await runMigrations(testMigrationUrl);
    appPool = createDatabasePool(testDatabaseUrl);
    appDb = createDrizzleClient(appPool);
  });

  afterAll(async () => {
    const storage = getStorageProvider();
    for (const key of createdKeysToCleanup) {
      await storage.deleteObject(key).catch(() => undefined);
    }
    await appPool.end();
  });

  it("executa os 8 cenários ponta a ponta contra PostgreSQL 16 e R2 real", async () => {
    const storage = getStorageProvider();
    expect(storage.providerName).toBe("cloudflare_r2");

    const orgA = await registerOrg("a");
    const orgB = await registerOrg("b");
    const pdfBytes = await createSamplePdfBuffer(`StackSign E2E ${runId}`);
    const localSha256 = crypto.createHash("sha256").update(pdfBytes).digest("hex");

    // 1. Upload pela API -> documento available
    const uploadRes = await uploadDocumentRoute(
      buildMultipartRequest(`${origin}/api/v1/documents`, "contrato-e2e.pdf", pdfBytes, {
        origin,
        cookie: orgA.cookie,
        "idempotency-key": `e2e-upload-${runId}`,
      }),
    );
    expect(uploadRes.status).toBe(201);
    const uploadedDoc = (await uploadRes.json()).document;
    expect(uploadedDoc.status).toBe("available");
    expect(uploadedDoc.sha256Hash).toBe(localSha256);

    const [dbDoc] = await withTenantTransaction(appDb, orgA.tenantId, async (tx) =>
      tx.select().from(documents).where(eq(documents.id, uploadedDoc.id)),
    );
    expect(dbDoc?.objectKey).toBeTruthy();
    createdKeysToCleanup.push(dbDoc!.objectKey);

    // 2. Verificação SHA-256 -> hash idêntico aos bytes reais no R2
    const r2Stream = await storage.getObjectStream(dbDoc!.objectKey);
    const r2Integrity = await computeStreamSha256Hex(r2Stream);
    expect(r2Integrity.sha256Hex).toBe(localSha256);
    expect(r2Integrity.sizeBytes).toBe(pdfBytes.length);

    // 3. Download autenticado -> URL assinada válida + 200 OK com bytes íntegros
    const dlAuthRes = await downloadDocumentRoute(
      new Request(`${origin}/api/v1/documents/${uploadedDoc.id}/download`, {
        headers: { cookie: orgA.cookie },
      }),
      { params: Promise.resolve({ id: uploadedDoc.id }) },
    );
    expect(dlAuthRes.status).toBe(200);
    const { downloadUrl } = (await dlAuthRes.json()) as { downloadUrl: string };
    expect(downloadUrl).toContain("r2.cloudflarestorage.com");

    const realR2Fetch = await fetch(downloadUrl);
    expect(realR2Fetch.status).toBe(200);
    const fetchedBuf = Buffer.from(await realR2Fetch.arrayBuffer());
    expect(crypto.createHash("sha256").update(fetchedBuf).digest("hex")).toBe(localSha256);

    // 4. Download de outro tenant -> bloqueado (404)
    const crossTenantDl = await downloadDocumentRoute(
      new Request(`${origin}/api/v1/documents/${uploadedDoc.id}/download`, {
        headers: { cookie: orgB.cookie },
      }),
      { params: Promise.resolve({ id: uploadedDoc.id }) },
    );
    expect(crossTenantDl.status).toBe(404);

    // 5. Documento excluído (DELETE lógico) -> não pode ser baixado (409)
    const delRes = await deleteDocumentRoute(
      new Request(`${origin}/api/v1/documents/${uploadedDoc.id}`, {
        method: "DELETE",
        headers: { origin, cookie: orgA.cookie },
      }),
      { params: Promise.resolve({ id: uploadedDoc.id }) },
    );
    expect(delRes.status).toBe(200);
    expect((await delRes.json()).document.status).toBe("deleted");

    const dlAfterDelete = await downloadDocumentRoute(
      new Request(`${origin}/api/v1/documents/${uploadedDoc.id}/download`, {
        headers: { cookie: orgA.cookie },
      }),
      { params: Promise.resolve({ id: uploadedDoc.id }) },
    );
    expect(dlAfterDelete.status).toBe(409);

    // 6. Reconciliação -> remove órfão real criado por este teste no stacksign-homolog (sem apagar o deleted)
    const orphanKey = `tenants/${orgA.tenantId}/original/orphan-e2e-${runId}.pdf`;
    createdKeysToCleanup.push(orphanKey);
    await storage.putObject({
      objectKey: orphanKey,
      body: Buffer.from("ORPHAN_E2E"),
      contentType: "application/pdf",
      contentLength: 10,
    });
    expect((await storage.headObject(orphanKey)).exists).toBe(true);

    const reconcileRes = await reconcileDocumentsRoute(
      new Request(`${origin}/api/v1/documents/reconcile`, {
        method: "POST",
        headers: { origin, cookie: orgA.cookie },
      }),
    );
    expect(reconcileRes.status).toBe(200);
    const recJson = await reconcileRes.json();
    expect(recJson.reconciliation.orphanObjectKeysRemoved).toContain(orphanKey);
    expect((await storage.headObject(orphanKey)).exists).toBe(false);
    expect((await storage.headObject(dbDoc!.objectKey)).exists).toBe(true);

    // 7. Falha de upload (falso PDF) -> rejeitado (400), nunca fica available
    const fakeRes = await uploadDocumentRoute(
      buildMultipartRequest(`${origin}/api/v1/documents`, "falso.pdf", Buffer.from("NOT_A_PDF"), {
        origin,
        cookie: orgA.cookie,
      }),
    );
    expect(fakeRes.status).toBe(400);
    const [rejectedDoc] = await withTenantTransaction(appDb, orgA.tenantId, async (tx) =>
      tx
        .select()
        .from(documents)
        .where(and(eq(documents.tenantId, orgA.tenantId), eq(documents.originalFilename, "falso.pdf"))),
    );
    expect(rejectedDoc?.status).toBe("rejected");

    // 8. Auditoria -> eventos registrados sem exposição de segredos ou URLs assinadas
    const events = await withTenantTransaction(appDb, orgA.tenantId, async (tx) =>
      tx.select().from(auditEvents).where(eq(auditEvents.tenantId, orgA.tenantId)),
    );
    const eventTypes = events.map((e) => e.eventType);
    expect(eventTypes).toContain("document.upload_started");
    expect(eventTypes).toContain("document.upload_completed");
    expect(eventTypes).toContain("document.downloaded");
    expect(eventTypes).toContain("document.deleted");
    expect(eventTypes).toContain("document.reconciled");
    expect(eventTypes).toContain("document.upload_rejected");

    for (const ev of events) {
      const serialized = JSON.stringify(ev.metadataJson ?? {});
      expect(serialized).not.toContain("X-Amz-Signature");
      expect(serialized).not.toContain("r2.cloudflarestorage.com");
      expect(serialized).not.toContain(process.env.R2_SECRET_ACCESS_KEY!);
      expect(serialized).not.toContain(process.env.R2_ACCESS_KEY_ID!);
    }
  }, 60_000);
});
