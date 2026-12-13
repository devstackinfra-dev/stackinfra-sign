import { Readable } from "node:stream";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { parseR2Env, type R2Env } from "@/shared/validation/env";
import type {
  HeadObjectResult,
  ListedStorageObject,
  PutObjectInput,
  StorageProvider,
} from "./storage-provider";

function sanitizeContentDispositionFilename(filename: string): string {
  const safe = filename.replace(/["\\\r\n]/g, "_").slice(0, 120);
  return safe || "document.pdf";
}

export class R2StorageProvider implements StorageProvider {
  readonly providerName = "cloudflare_r2";
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(env: R2Env) {
    this.bucket = env.R2_BUCKET_NAME;
    this.client = new S3Client({
      region: env.R2_REGION,
      endpoint: env.R2_ENDPOINT,
      credentials: {
        accessKeyId: env.R2_ACCESS_KEY_ID,
        secretAccessKey: env.R2_SECRET_ACCESS_KEY,
      },
      forcePathStyle: true,
    });
  }

  async putObject(input: PutObjectInput): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: input.objectKey,
        Body: input.body,
        ContentType: input.contentType,
        ContentLength: input.contentLength,
        ...(input.sha256Base64 ? { ChecksumSHA256: input.sha256Base64 } : {}),
      }),
    );
  }

  async headObject(objectKey: string): Promise<HeadObjectResult> {
    try {
      const res = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: objectKey,
        }),
      );
      return {
        exists: true,
        contentLength: res.ContentLength,
        etag: res.ETag,
      };
    } catch (err) {
      const code = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
      if (code === 404) {
        return { exists: false };
      }
      throw err;
    }
  }

  async getObjectStream(objectKey: string): Promise<Readable> {
    const res = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: objectKey,
      }),
    );

    if (!res.Body) {
      throw new Error("Objeto sem corpo retornado pelo storage.");
    }

    if (res.Body instanceof Readable) {
      return res.Body;
    }

    return Readable.fromWeb(res.Body.transformToWebStream() as unknown as import("node:stream/web").ReadableStream);
  }

  async getSignedDownloadUrl(
    objectKey: string,
    ttlSeconds: number,
    downloadFilename: string,
  ): Promise<string> {
    const safeName = sanitizeContentDispositionFilename(downloadFilename);
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: objectKey,
      ResponseContentType: "application/pdf",
      ResponseContentDisposition: `attachment; filename="${safeName}"`,
    });

    return getSignedUrl(this.client, command, { expiresIn: ttlSeconds });
  }

  async deleteObject(objectKey: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: objectKey,
      }),
    );
  }

  async listObjects(prefix: string): Promise<ListedStorageObject[]> {
    const items: ListedStorageObject[] = [];
    let continuationToken: string | undefined;

    do {
      const res = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        }),
      );
      for (const obj of res.Contents ?? []) {
        if (obj.Key) {
          items.push({
            objectKey: obj.Key,
            sizeBytes: obj.Size ?? 0,
            lastModified: obj.LastModified,
          });
        }
      }
      continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (continuationToken);

    return items;
  }
}

let cachedProvider: StorageProvider | null = null;
let overrideProvider: StorageProvider | null = null;

export function setStorageProviderForTests(provider: StorageProvider | null): void {
  overrideProvider = provider;
}

export function getStorageProvider(): StorageProvider {
  if (overrideProvider) return overrideProvider;
  if (cachedProvider) return cachedProvider;

  const env = parseR2Env();
  cachedProvider = new R2StorageProvider(env);
  return cachedProvider;
}
