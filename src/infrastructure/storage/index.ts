export * from "./storage-provider";
export * from "./r2-storage-provider";
export * from "./local-dev-storage-provider";

import { parseR2Env } from "@/shared/validation/env";
import { LocalDevStorageProvider } from "./local-dev-storage-provider";
import { R2StorageProvider } from "./r2-storage-provider";
import type { StorageProvider } from "./storage-provider";

let cachedProvider: StorageProvider | null = null;

export function setStorageProviderForTests(provider: StorageProvider | null): void {
  cachedProvider = provider;
}

export function getDefaultStorageProvider(): StorageProvider {
  if (cachedProvider) return cachedProvider;

  const hasR2 =
    Boolean(process.env.R2_ACCOUNT_ID?.trim()) &&
    Boolean(process.env.R2_ACCESS_KEY_ID?.trim()) &&
    Boolean(process.env.R2_SECRET_ACCESS_KEY?.trim()) &&
    Boolean((process.env.R2_BUCKET_NAME ?? process.env.R2_BUCKET)?.trim());

  if (hasR2) {
    cachedProvider = new R2StorageProvider(parseR2Env());
    return cachedProvider;
  }

  cachedProvider = new LocalDevStorageProvider();
  return cachedProvider;
}
