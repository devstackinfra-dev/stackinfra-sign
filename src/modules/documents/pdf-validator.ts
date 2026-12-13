import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { fileTypeFromFile } from "file-type";
import { PDFDocument } from "pdf-lib";

export class DocumentValidationError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: "VALIDATION_ERROR" | "DOCUMENT_REJECTED",
    message: string,
  ) {
    super(message);
    this.name = "DocumentValidationError";
  }
}

export function sanitizeOriginalFilename(rawName: string): string {
  const base = path.basename(rawName || "document.pdf");
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);

  if (!cleaned || !cleaned.toLowerCase().endsWith(".pdf")) {
    throw new DocumentValidationError(
      400,
      "DOCUMENT_REJECTED",
      "Apenas arquivos com extensão .pdf são aceitos.",
    );
  }
  return cleaned;
}

export interface StreamedTempFile {
  tempPath: string;
  sizeBytes: number;
  sha256Hex: string;
  sha256Base64: string;
}

/**
 * Grava o stream em arquivo temporário calculando SHA-256 em passada única
 * e abortando imediatamente se ultrapassar `maxSizeBytes` ou `timeoutMs`.
 */
export async function streamToTempWithSha256(
  inputStream: Readable,
  maxSizeBytes: number,
  timeoutMs: number,
): Promise<StreamedTempFile> {
  const tempPath = path.join(os.tmpdir(), `stacksign-upload-${crypto.randomUUID()}.bin`);
  const writeStream = fs.createWriteStream(tempPath, { flags: "wx", mode: 0o600 });
  const hash = crypto.createHash("sha256");
  let sizeBytes = 0;
  let aborted = false;
  let inputEnded = false;

  const cleanup = async () => {
    await fsp.rm(tempPath, { force: true }).catch(() => undefined);
  };

  return new Promise<StreamedTempFile>((resolve, reject) => {
    const timer = setTimeout(() => {
      aborted = true;
      inputStream.destroy();
      writeStream.destroy();
      void cleanup().finally(() => {
        reject(new DocumentValidationError(408, "DOCUMENT_REJECTED", "Tempo limite de upload excedido."));
      });
    }, timeoutMs);

    inputStream.on("data", (chunk: Buffer) => {
      if (aborted) return;
      sizeBytes += chunk.length;
      if (sizeBytes > maxSizeBytes) {
        aborted = true;
        clearTimeout(timer);
        inputStream.destroy();
        writeStream.destroy();
        void cleanup().finally(() => {
          reject(
            new DocumentValidationError(
              413,
              "DOCUMENT_REJECTED",
              `Arquivo excede o limite máximo de ${maxSizeBytes} bytes.`,
            ),
          );
        });
        return;
      }
      hash.update(chunk);
      if (!writeStream.write(chunk)) {
        inputStream.pause();
      }
    });

    writeStream.on("drain", () => {
      if (!aborted) inputStream.resume();
    });

    inputStream.on("end", () => {
      inputEnded = true;
      if (aborted) return;
      writeStream.end();
    });

    inputStream.on("close", () => {
      if (aborted || inputEnded || inputStream.readableEnded) return;
      aborted = true;
      clearTimeout(timer);
      writeStream.destroy();
      void cleanup().finally(() => {
        reject(
          new DocumentValidationError(
            400,
            "DOCUMENT_REJECTED",
            "Upload interrompido antes da conclusão.",
          ),
        );
      });
    });

    inputStream.on("error", (err) => {
      if (aborted) return;
      aborted = true;
      clearTimeout(timer);
      writeStream.destroy();
      void cleanup().finally(() => reject(err));
    });

    writeStream.on("error", (err) => {
      if (aborted) return;
      aborted = true;
      clearTimeout(timer);
      inputStream.destroy();
      void cleanup().finally(() => reject(err));
    });

    writeStream.on("finish", () => {
      if (aborted) return;
      clearTimeout(timer);
      if (sizeBytes === 0) {
        void cleanup().finally(() => {
          reject(new DocumentValidationError(400, "DOCUMENT_REJECTED", "Arquivo vazio."));
        });
        return;
      }
      const digest = hash.digest();
      resolve({
        tempPath,
        sizeBytes,
        sha256Hex: digest.toString("hex"),
        sha256Base64: digest.toString("base64"),
      });
    });
  });
}

/**
 * Validação real do arquivo PDF: magic bytes via `file-type` e estrutura via `pdf-lib`.
 */
export async function validatePdfTempFile(tempPath: string): Promise<{ pageCount: number }> {
  const detected = await fileTypeFromFile(tempPath);
  if (!detected || detected.mime !== "application/pdf") {
    throw new DocumentValidationError(
      400,
      "DOCUMENT_REJECTED",
      "O conteúdo do arquivo não corresponde a um PDF válido.",
    );
  }

  const bytes = await fsp.readFile(tempPath);
  try {
    const pdf = await PDFDocument.load(bytes, {
      ignoreEncryption: false,
      throwOnInvalidObject: true,
    });
    const pageCount = pdf.getPageCount();
    if (pageCount < 1) {
      throw new DocumentValidationError(
        400,
        "DOCUMENT_REJECTED",
        "PDF sem páginas válidas.",
      );
    }
    return { pageCount };
  } catch (err) {
    if (err instanceof DocumentValidationError) throw err;
    throw new DocumentValidationError(
      400,
      "DOCUMENT_REJECTED",
      "Estrutura do PDF inválida, corrompida ou protegida por senha.",
    );
  }
}

export async function computeStreamSha256Hex(stream: Readable): Promise<{
  sha256Hex: string;
  sizeBytes: number;
}> {
  const hash = crypto.createHash("sha256");
  let sizeBytes = 0;

  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    sizeBytes += buf.length;
    hash.update(buf);
  }

  return {
    sha256Hex: hash.digest("hex"),
    sizeBytes,
  };
}
