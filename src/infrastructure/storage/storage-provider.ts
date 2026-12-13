import type { Readable } from "node:stream";

export interface PutObjectInput {
  objectKey: string;
  body: Readable | Buffer;
  contentType: string;
  contentLength: number;
  sha256Base64?: string;
}

export interface HeadObjectResult {
  exists: boolean;
  contentLength?: number;
  etag?: string;
}

export interface ListedStorageObject {
  objectKey: string;
  sizeBytes: number;
  lastModified?: Date;
}

export interface ListedStoragePage {
  objects: ListedStorageObject[];
  nextContinuationToken?: string;
}

/**
 * Interface de armazenamento desacoplada do SDK do provedor (Cloudflare R2 / S3).
 * Nenhum módulo de domínio deve importar `@aws-sdk/*` diretamente.
 */
export interface StorageProvider {
  readonly providerName: string;
  putObject(input: PutObjectInput): Promise<void>;
  headObject(objectKey: string): Promise<HeadObjectResult>;
  getObjectStream(objectKey: string): Promise<Readable>;
  getSignedDownloadUrl(
    objectKey: string,
    ttlSeconds: number,
    downloadFilename: string,
  ): Promise<string>;
  deleteObject(objectKey: string): Promise<void>;
  listObjects(prefix: string): Promise<ListedStorageObject[]>;
  listObjectsPage?(
    prefix: string,
    continuationToken?: string,
    maxKeys?: number,
  ): Promise<ListedStoragePage>;
}
