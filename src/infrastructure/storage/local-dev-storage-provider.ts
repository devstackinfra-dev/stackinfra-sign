import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { timingSafeEqualSecret } from "@/infrastructure/crypto";
import type {
  HeadObjectResult,
  ListedStorageObject,
  ListedStoragePage,
  PutObjectInput,
  StorageProvider,
} from "./storage-provider";

/**
 * Armazenamento local exclusivo para desenvolvimento e testes quando
 * credenciais de Cloudflare R2 não estiverem configuradas.
 * Nunca deve ser usado em produção.
 */
export class LocalDevStorageProvider implements StorageProvider {
  public readonly providerName = "local_dev_fs";
  private readonly baseDir: string;

  constructor(baseDir = path.resolve(process.cwd(), ".local-storage")) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("LocalDevStorageProvider não é permitido em produção. Configure Cloudflare R2.");
    }
    this.baseDir = baseDir;
  }

  private resolvePath(objectKey: string): string {
    const normalized = path.normalize(objectKey).replace(/^(\.\.(\/|\\|$))+/, "");
    const full = path.resolve(this.baseDir, normalized);
    if (!full.startsWith(this.baseDir)) {
      throw new Error("Invalid object key path");
    }
    return full;
  }

  async putObject(input: PutObjectInput): Promise<void> {
    const target = this.resolvePath(input.objectKey);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    if (Buffer.isBuffer(input.body)) {
      await fsp.writeFile(target, input.body);
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of input.body) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    await fsp.writeFile(target, Buffer.concat(chunks));
  }

  async headObject(objectKey: string): Promise<HeadObjectResult> {
    const target = this.resolvePath(objectKey);
    try {
      const st = await fsp.stat(target);
      return { exists: true, contentLength: st.size };
    } catch {
      return { exists: false };
    }
  }

  async getObjectStream(objectKey: string): Promise<Readable> {
    const target = this.resolvePath(objectKey);
    return fs.createReadStream(target);
  }

  async getSignedDownloadUrl(
    objectKey: string,
    ttlSeconds: number,
    downloadFilename: string,
  ): Promise<string> {
    const base = (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const secret = process.env.AUTH_SECRET || "local-dev-storage-secret";
    const sig = crypto
      .createHmac("sha256", secret)
      .update(`${objectKey}|${downloadFilename}|${exp}`)
      .digest("base64url");
    return `${base}/api/v1/storage/local?key=${encodeURIComponent(objectKey)}&filename=${encodeURIComponent(downloadFilename)}&exp=${exp}&sig=${encodeURIComponent(sig)}`;
  }

  static verifyLocalDownloadSignature(
    objectKey: string,
    downloadFilename: string,
    exp: number,
    sig: string,
  ): boolean {
    if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
    const secret = process.env.AUTH_SECRET || "local-dev-storage-secret";
    const expected = crypto
      .createHmac("sha256", secret)
      .update(`${objectKey}|${downloadFilename}|${exp}`)
      .digest("base64url");
    return timingSafeEqualSecret(sig, expected);
  }

  async deleteObject(objectKey: string): Promise<void> {
    const target = this.resolvePath(objectKey);
    await fsp.rm(target, { force: true });
  }

  async listObjects(prefix: string): Promise<ListedStorageObject[]> {
    const page = await this.listObjectsPage(prefix, undefined, 1000);
    return page.objects;
  }

  async listObjectsPage(
    prefix: string,
    _continuationToken?: string,
    maxKeys = 1000,
  ): Promise<ListedStoragePage> {
    const results: ListedStorageObject[] = [];
    const walk = async (dir: string) => {
      let entries: fs.Dirent[];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (results.length >= maxKeys) return;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else {
          const rel = path.relative(this.baseDir, full).split(path.sep).join("/");
          if (rel.startsWith(prefix)) {
            const st = await fsp.stat(full);
            results.push({ objectKey: rel, sizeBytes: st.size, lastModified: st.mtime });
          }
        }
      }
    };
    await walk(this.baseDir);
    return { objects: results };
  }
}
