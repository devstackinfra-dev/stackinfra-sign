import { NextResponse } from "next/server";
import { LocalDevStorageProvider } from "@/infrastructure/storage";
import { getOrCreateRequestId, jsonError } from "@/shared/http";

export async function GET(request: Request) {
  const requestId = getOrCreateRequestId(request);
  if (process.env.NODE_ENV === "production") {
    return jsonError(404, "RESOURCE_NOT_FOUND", "Recurso não encontrado.", requestId);
  }

  const url = new URL(request.url);
  const key = url.searchParams.get("key") ?? "";
  const filename = (url.searchParams.get("filename") ?? "documento.pdf").replace(/["\r\n\\]/g, "_");
  const exp = Number(url.searchParams.get("exp") ?? "0");
  const sig = url.searchParams.get("sig") ?? "";

  if (!key || !LocalDevStorageProvider.verifyLocalDownloadSignature(key, filename, exp, sig)) {
    return jsonError(403, "FORBIDDEN", "URL pré-assinada local inválida ou expirada.", requestId);
  }

  try {
    const provider = new LocalDevStorageProvider();
    const head = await provider.headObject(key);
    if (!head.exists) {
      return jsonError(404, "RESOURCE_NOT_FOUND", "Arquivo não encontrado no storage local.", requestId);
    }
    const stream = await provider.getObjectStream(key);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const bytes = Buffer.concat(chunks);
    return new NextResponse(bytes, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${filename}"`,
        "Cache-Control": "no-store",
        "x-request-id": requestId,
      },
    });
  } catch {
    return jsonError(500, "INTERNAL_ERROR", "Erro ao ler arquivo do storage local.", requestId);
  }
}
