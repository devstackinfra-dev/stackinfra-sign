import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { Worker } from "node:worker_threads";
import { fileTypeFromFile } from "file-type";
import { PDFDocument } from "pdf-lib";

// Mantém referência estática para garantir rastreamento pelo Next.js output file tracing
void PDFDocument;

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
 * Semáforo simples para limitar a concorrência de `validatePdfTempFile` e evitar
 * picos simultâneos de memória (ex.: maxConcurrency * DOCUMENT_MAX_SIZE_BYTES).
 */
let activePdfValidations = 0;
const pdfValidationQueue: Array<() => void> = [];

async function withPdfValidationSlot<T>(
  maxConcurrency: number,
  fn: () => Promise<T>,
): Promise<T> {
  if (activePdfValidations >= maxConcurrency) {
    await new Promise<void>((resolve) => {
      pdfValidationQueue.push(resolve);
    });
  }
  activePdfValidations += 1;
  try {
    return await fn();
  } finally {
    activePdfValidations -= 1;
    const next = pdfValidationQueue.shift();
    if (next) next();
  }
}

/**
 * Remove arquivos temporários órfãos (`stacksign-upload-*.bin`) mais antigos que `maxAgeMs`
 * (ex.: após reinicialização abrupta do processo).
 */
export async function cleanupStaleTempFiles(maxAgeMs: number): Promise<number> {
  const tmpDir = os.tmpdir();
  const entries = await fsp.readdir(tmpDir).catch(() => [] as string[]);
  const cutoff = Date.now() - maxAgeMs;
  let removed = 0;

  for (const name of entries) {
    if (!name.startsWith("stacksign-upload-") || !name.endsWith(".bin")) continue;
    const fullPath = path.join(tmpDir, name);
    try {
      const stat = await fsp.stat(fullPath);
      if (stat.isFile() && stat.mtimeMs < cutoff) {
        await fsp.rm(fullPath, { force: true });
        removed += 1;
      }
    } catch {
      // Ignora arquivo já removido concorrentemente
    }
  }
  return removed;
}

const DEFAULT_PDF_WORKER_SCRIPT = `
const { parentPort, workerData } = require("node:worker_threads");
const fsp = require("node:fs/promises");
const { PDFDocument } = require("pdf-lib");

(async () => {
  try {
    const bytes = await fsp.readFile(workerData.tempPath);
    const pdf = await PDFDocument.load(bytes, {
      ignoreEncryption: false,
      throwOnInvalidObject: true,
    });
    const pageCount = pdf.getPageCount();
    parentPort.postMessage({ ok: true, pageCount });
  } catch (err) {
    parentPort.postMessage({
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    });
  }
})();
`;

export async function runPdfWorkerValidation(
  tempPath: string,
  timeoutMs: number,
  workerScript = DEFAULT_PDF_WORKER_SCRIPT,
): Promise<{ pageCount: number }> {
  return new Promise<{ pageCount: number }>((resolve, reject) => {
    const worker = new Worker(workerScript, {
      eval: true,
      workerData: { tempPath },
    });

    let settled = false;
    let timedOut = false;
    let handlingResult = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const timer = setTimeout(() => {
      if (handlingResult || settled) return;
      timedOut = true;
      void worker.terminate().finally(() => {
        finish(() =>
          reject(
            new DocumentValidationError(
              408,
              "DOCUMENT_REJECTED",
              "Tempo limite excedido durante validação estrutural do PDF.",
            ),
          ),
        );
      });
    }, timeoutMs);

    worker.on("message", (msg: { ok: boolean; pageCount?: number; message?: string }) => {
      if (timedOut || handlingResult) return;
      handlingResult = true;
      clearTimeout(timer);
      if (msg.ok) {
        const pageCount = msg.pageCount ?? 0;
        void worker.terminate().finally(() => {
          if (pageCount < 1) {
            finish(() =>
              reject(
                new DocumentValidationError(400, "DOCUMENT_REJECTED", "PDF sem páginas válidas."),
              ),
            );
          } else {
            finish(() => resolve({ pageCount }));
          }
        });
      } else {
        void worker.terminate().finally(() => {
          finish(() =>
            reject(
              new DocumentValidationError(
                400,
                "DOCUMENT_REJECTED",
                "Estrutura do PDF inválida, corrompida ou protegida por senha.",
              ),
            ),
          );
        });
      }
    });

    worker.on("error", () => {
      if (timedOut || handlingResult) return;
      handlingResult = true;
      clearTimeout(timer);
      void worker.terminate().finally(() => {
        finish(() =>
          reject(
            new DocumentValidationError(
              400,
              "DOCUMENT_REJECTED",
              "Falha interna ao validar estrutura do PDF.",
            ),
          ),
        );
      });
    });

    worker.on("exit", (code) => {
      if (timedOut || settled || handlingResult) return;
      finish(() =>
        reject(
          new DocumentValidationError(
            400,
            "DOCUMENT_REJECTED",
            `Validação do PDF encerrada inesperadamente (código ${code}).`,
          ),
        ),
      );
    });
  });
}

/**
 * Validação real do arquivo PDF: magic bytes via `file-type`, controle de concorrência/memória
 * e inspeção estrutural em `node:worker_threads` com encerramento efetivo via `worker.terminate()`.
 */
export async function validatePdfTempFile(
  tempPath: string,
  options: {
    maxBytes?: number;
    maxConcurrency?: number;
    timeoutMs?: number;
    workerScript?: string;
  } = {},
): Promise<{ pageCount: number }> {
  const maxBytes = options.maxBytes ?? 20_971_520;
  const maxConcurrency = options.maxConcurrency ?? 2;
  const timeoutMs = options.timeoutMs ?? 15_000;

  const stat = await fsp.stat(tempPath);
  if (stat.size > maxBytes) {
    throw new DocumentValidationError(
      413,
      "DOCUMENT_REJECTED",
      `Arquivo excede o limite máximo de ${maxBytes} bytes.`,
    );
  }

  const detected = await fileTypeFromFile(tempPath);
  if (!detected || detected.mime !== "application/pdf") {
    throw new DocumentValidationError(
      400,
      "DOCUMENT_REJECTED",
      "O conteúdo do arquivo não corresponde a um PDF válido.",
    );
  }

  return withPdfValidationSlot(maxConcurrency, async () => {
    return runPdfWorkerValidation(tempPath, timeoutMs, options.workerScript);
  });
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
