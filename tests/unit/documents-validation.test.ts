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
});
