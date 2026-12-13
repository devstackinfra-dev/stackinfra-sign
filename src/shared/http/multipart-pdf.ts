import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import Busboy from "busboy";
import { DocumentValidationError } from "@/modules/documents";

export interface ExtractedPdfStream {
  filename: string;
  envelopeId: string | null;
  stream: Readable;
}

/**
 * Extrai o stream do arquivo PDF diretamente de `request.body` sem carregar
 * o corpo inteiro em memória (suporta `multipart/form-data` via Busboy e
 * `application/pdf` direto).
 */
export async function extractPdfUploadStream(
  request: Request,
  maxSizeBytes: number,
): Promise<ExtractedPdfStream> {
  if (!request.body) {
    throw new DocumentValidationError(400, "DOCUMENT_REJECTED", "Corpo da requisição vazio.");
  }

  const contentType = request.headers.get("content-type") ?? "";
  const nodeBody = Readable.fromWeb(request.body as unknown as WebReadableStream);

  if (contentType.startsWith("application/pdf")) {
    const filename = request.headers.get("x-document-filename") ?? "document.pdf";
    const envelopeId = request.headers.get("x-envelope-id") ?? null;
    return { filename, envelopeId, stream: nodeBody };
  }

  if (!contentType.includes("multipart/form-data")) {
    throw new DocumentValidationError(
      400,
      "VALIDATION_ERROR",
      "Content-Type deve ser multipart/form-data ou application/pdf.",
    );
  }

  return new Promise<ExtractedPdfStream>((resolve, reject) => {
    let settled = false;
    let envelopeId: string | null = null;

    const busboy = Busboy({
      headers: { "content-type": contentType },
      limits: {
        files: 1,
        fileSize: maxSizeBytes + 1, // +1 para o streamToTempWithSha256 capturar e rejeitar com 413
      },
    });

    busboy.on("field", (name, val) => {
      if (name === "envelopeId" && val) {
        envelopeId = val.trim();
      }
    });

    busboy.on("file", (fieldname, fileStream, info) => {
      if (settled) {
        fileStream.resume();
        return;
      }
      if (fieldname !== "file") {
        fileStream.resume();
        return;
      }
      settled = true;
      resolve({
        filename: info.filename || "document.pdf",
        envelopeId,
        stream: fileStream,
      });
    });

    busboy.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(new DocumentValidationError(400, "VALIDATION_ERROR", `Multipart inválido: ${String(err)}`));
      }
    });

    busboy.on("finish", () => {
      if (!settled) {
        settled = true;
        reject(new DocumentValidationError(400, "DOCUMENT_REJECTED", "Campo 'file' ausente."));
      }
    });

    nodeBody.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    nodeBody.pipe(busboy);
  });
}
