import { z } from "zod";

export const baseEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

export type BaseEnv = z.infer<typeof baseEnvSchema>;

export function parseBaseEnv(source: Record<string, string | undefined> = process.env): BaseEnv {
  return baseEnvSchema.parse({
    NODE_ENV: source.NODE_ENV,
    APP_URL: source.APP_URL,
    LOG_LEVEL: source.LOG_LEVEL,
  });
}

export const r2EnvSchema = z.object({
  R2_ACCOUNT_ID: z.string().min(1),
  R2_ACCESS_KEY_ID: z.string().min(1),
  R2_SECRET_ACCESS_KEY: z.string().min(1),
  R2_BUCKET_NAME: z.string().min(1),
  R2_ENDPOINT: z.string().url(),
  R2_REGION: z.string().min(1).default("auto"),
});

export type R2Env = z.infer<typeof r2EnvSchema>;

export function parseR2Env(source: Record<string, string | undefined> = process.env): R2Env {
  return r2EnvSchema.parse({
    R2_ACCOUNT_ID: source.R2_ACCOUNT_ID,
    R2_ACCESS_KEY_ID: source.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: source.R2_SECRET_ACCESS_KEY,
    R2_BUCKET_NAME: source.R2_BUCKET_NAME ?? source.R2_BUCKET,
    R2_ENDPOINT:
      source.R2_ENDPOINT ??
      (source.R2_ACCOUNT_ID
        ? `https://${source.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`
        : undefined),
    R2_REGION: source.R2_REGION,
  });
}

export const documentPolicyEnvSchema = z.object({
  DOCUMENT_MAX_SIZE_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .max(50 * 1024 * 1024)
    .default(20_971_520), // 20 MiB
  DOCUMENT_UPLOAD_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(120_000),
  DOCUMENT_DOWNLOAD_URL_TTL_SECONDS: z.coerce.number().int().min(10).max(900).default(120),
  DOCUMENT_STORAGE_TIMEOUT_MS: z.coerce.number().int().min(500).max(120_000).default(30_000),
  DOCUMENT_PDF_VALIDATION_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
  DOCUMENT_PDF_VALIDATION_TIMEOUT_MS: z.coerce.number().int().min(500).max(60_000).default(15_000),
  DOCUMENT_TEMP_TTL_MINUTES: z.coerce.number().int().min(1).max(1440).default(60),
});

export type DocumentPolicyEnv = z.infer<typeof documentPolicyEnvSchema>;

export function parseDocumentPolicyEnv(
  source: Record<string, string | undefined> = process.env,
): DocumentPolicyEnv {
  return documentPolicyEnvSchema.parse({
    DOCUMENT_MAX_SIZE_BYTES: source.DOCUMENT_MAX_SIZE_BYTES,
    DOCUMENT_UPLOAD_TIMEOUT_MS: source.DOCUMENT_UPLOAD_TIMEOUT_MS,
    DOCUMENT_DOWNLOAD_URL_TTL_SECONDS: source.DOCUMENT_DOWNLOAD_URL_TTL_SECONDS,
    DOCUMENT_STORAGE_TIMEOUT_MS: source.DOCUMENT_STORAGE_TIMEOUT_MS,
    DOCUMENT_PDF_VALIDATION_MAX_CONCURRENCY: source.DOCUMENT_PDF_VALIDATION_MAX_CONCURRENCY,
    DOCUMENT_PDF_VALIDATION_TIMEOUT_MS: source.DOCUMENT_PDF_VALIDATION_TIMEOUT_MS,
    DOCUMENT_TEMP_TTL_MINUTES: source.DOCUMENT_TEMP_TTL_MINUTES,
  });
}
