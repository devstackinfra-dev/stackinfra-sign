import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  sanitizeOriginalFilename,
  streamToTempWithSha256,
  validatePdfTempFile,
} from "@/modules/documents";
import { cleanupStaleTempFiles } from "@/modules/documents/pdf-validator";
import { extractPdfUploadStream } from "@/shared/http/multipart-pdf";
import { parseDocumentPolicyEnv, parseR2Env } from "@/shared/validation/env";

async function createValidPdfBytes(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  return doc.save();
}

describe("Documents PDF validation & streaming", () => {
  it("sanitizes filename and enforces .pdf extension", () => {
    expect(sanitizeOriginalFilename("../../evil/Contrato Final.pdf")).toBe("Contrato Final.pdf");
    expect(() => sanitizeOriginalFilename("script.exe")).toThrow();
    expect(() => sanitizeOriginalFilename("nota.docx")).toThrow();
  });

  it("streams bytes, computes SHA-256 and enforces maxSizeBytes", async () => {
    const pdfBytes = await createValidPdfBytes();
    const res = await streamToTempWithSha256(
      Readable.from([Buffer.from(pdfBytes)]),
      1024 * 1024,
      10_000,
    );

    try {
      expect(res.sizeBytes).toBe(pdfBytes.byteLength);
      expect(res.sha256Hex).toMatch(/^[a-f0-9]{64}$/);
      const validation = await validatePdfTempFile(res.tempPath);
      expect(validation.pageCount).toBe(1);
    } finally {
      await fsp.rm(res.tempPath, { force: true });
    }

    await expect(
      streamToTempWithSha256(
        Readable.from([Buffer.alloc(2048, 0x41)]),
        1024,
        10_000,
      ),
    ).rejects.toThrow(/limite máximo/i);
  });

  it("rejects fake .pdf (text/binary) and truncated PDFs", async () => {
    const fakePath = path.join(os.tmpdir(), `fake-${Date.now()}.pdf`);
    await fsp.writeFile(fakePath, "Not a real PDF file");
    try {
      await expect(validatePdfTempFile(fakePath)).rejects.toThrow();
    } finally {
      await fsp.rm(fakePath, { force: true });
    }

    const truncatedPath = path.join(os.tmpdir(), `trunc-${Date.now()}.pdf`);
    await fsp.writeFile(truncatedPath, "%PDF-1.7\n1 0 obj\n<<>>");
    try {
      await expect(validatePdfTempFile(truncatedPath)).rejects.toThrow();
    } finally {
      await fsp.rm(truncatedPath, { force: true });
    }
  });

  it("validates R2 and DocumentPolicy env schemas", () => {
    const policy = parseDocumentPolicyEnv({});
    expect(policy.DOCUMENT_MAX_SIZE_BYTES).toBe(20_971_520);
    expect(policy.DOCUMENT_DOWNLOAD_URL_TTL_SECONDS).toBe(120);

    const r2 = parseR2Env({
      R2_ACCOUNT_ID: "acc123",
      R2_ACCESS_KEY_ID: "key123",
      R2_SECRET_ACCESS_KEY: "sec123",
      R2_BUCKET_NAME: "stacksign-homolog",
    });
    expect(r2.R2_ENDPOINT).toBe("https://acc123.r2.cloudflarestorage.com");
    expect(r2.R2_REGION).toBe("auto");
  });

  it("cleans up temp file immediately when upload stream is aborted mid-transfer", async () => {
    const beforeFiles = (await fsp.readdir(os.tmpdir())).filter((f) =>
      f.startsWith("stacksign-upload-"),
    );

    const stream = new Readable({ read() {} });
    const promise = streamToTempWithSha256(stream, 1024 * 1024, 30_000);

    stream.push(Buffer.from("%PDF-1.7\npartial-content"));
    // Simula interrupção abrupta do cliente antes do fim do stream
    setTimeout(() => stream.destroy(), 15);

    await expect(promise).rejects.toThrow(/interrompido/i);

    const afterFiles = (await fsp.readdir(os.tmpdir())).filter((f) =>
      f.startsWith("stacksign-upload-"),
    );
    expect(afterFiles.length).toBeLessThanOrEqual(beforeFiles.length);
  });

  it("rejects multipart with multiple files and excessive fields", async () => {
    const boundary = "----MultiBoundary123";
    const twoFilesBody = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.7\n` +
        `\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="b.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.7\n` +
        `\r\n--${boundary}--\r\n`,
    );
    const reqTwoFiles = new Request("http://localhost:3000/api/v1/documents", {
      method: "POST",
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      body: twoFilesBody,
    });
    const extracted = await extractPdfUploadStream(reqTwoFiles, 1024 * 1024);
    await expect(
      (async () => {
        for await (const chunk of extracted.stream) {
          expect(chunk).toBeDefined();
        }
        await extracted.finalize?.();
      })(),
    ).rejects.toThrow(/um arquivo/i);

    let manyFields = "";
    for (let i = 0; i < 7; i++) {
      manyFields += `--${boundary}\r\nContent-Disposition: form-data; name="f${i}"\r\n\r\nval${i}\r\n`;
    }
    manyFields += `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.7\n\r\n--${boundary}--\r\n`;

    const reqManyFields = new Request("http://localhost:3000/api/v1/documents", {
      method: "POST",
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      body: Buffer.from(manyFields),
    });
    await expect(extractPdfUploadStream(reqManyFields, 1024 * 1024)).rejects.toThrow(/campos/i);
  });

  it("cleans up stale temp files older than maxAgeMs while keeping fresh ones", async () => {
    const staleFile = path.join(os.tmpdir(), `stacksign-upload-stale-${Date.now()}.bin`);
    const freshFile = path.join(os.tmpdir(), `stacksign-upload-fresh-${Date.now()}.bin`);
    await fsp.writeFile(staleFile, "old");
    await fsp.writeFile(freshFile, "new");
    const oldTime = new Date(Date.now() - 120_000);
    await fsp.utimes(staleFile, oldTime, oldTime);

    try {
      const removed = await cleanupStaleTempFiles(60_000);
      expect(removed).toBeGreaterThanOrEqual(1);
      await expect(fsp.stat(staleFile)).rejects.toThrow();
      await expect(fsp.stat(freshFile)).resolves.toBeTruthy();
    } finally {
      await fsp.rm(staleFile, { force: true });
      await fsp.rm(freshFile, { force: true });
    }
  });

  it("terminates PDF worker on timeout, holds semaphore slot until exit, and handles worker crashes", async () => {
    const validBytes = await createValidPdfBytes();
    const pdfPath = path.join(os.tmpdir(), `worker-test-${Date.now()}.pdf`);
    await fsp.writeFile(pdfPath, validBytes);

    try {
      // 1. Timeout encerra o Worker e mantém o semáforo (maxConcurrency=1) ocupado até o término
      const slowWorker = `setInterval(() => {}, 50);`;
      const order: string[] = [];

      const p1 = validatePdfTempFile(pdfPath, {
        maxConcurrency: 1,
        timeoutMs: 80,
        workerScript: slowWorker,
      }).catch((err) => {
        order.push("first_terminated");
        return err;
      });

      // Garante que p1 ocupe o semáforo antes de p2 entrar na fila
      await new Promise((r) => setTimeout(r, 25));

      const fastWorker = `
        const { parentPort } = require("node:worker_threads");
        setTimeout(() => parentPort.postMessage({ ok: true, pageCount: 1 }), 20);
      `;
      const p2 = validatePdfTempFile(pdfPath, {
        maxConcurrency: 1,
        timeoutMs: 5000,
        workerScript: fastWorker,
      }).then((res) => {
        order.push("second_completed");
        return res;
      });

      const [err1, res2] = await Promise.all([p1, p2]);
      expect(err1).toBeInstanceOf(Error);
      expect(err1.message).toMatch(/tempo limite/i);
      expect(res2.pageCount).toBe(1);
      expect(order).toEqual(["first_terminated", "second_completed"]);

      // 2. Erro não tratado no Worker e saída inesperada (exit 2)
      await expect(
        validatePdfTempFile(pdfPath, {
          timeoutMs: 2000,
          workerScript: `throw new Error("boom");`,
        }),
      ).rejects.toThrow(/falha interna/i);

      await expect(
        validatePdfTempFile(pdfPath, {
          timeoutMs: 2000,
          workerScript: `process.exit(2);`,
        }),
      ).rejects.toThrow(/inesperadamente/i);
    } finally {
      await fsp.rm(pdfPath, { force: true });
    }
  });
});
