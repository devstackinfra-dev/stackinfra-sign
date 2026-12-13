export * from "./storage-provider";
export * from "./r2-storage-provider";
export * from "./local-dev-storage-provider";

import { LocalDevStorageProvider } from "./local-dev-storage-provider";
import { getStorageProvider } from "./r2-storage-provider";
import type { StorageProvider } from "./storage-provider";

let localFallbackProvider: StorageProvider | null = null;

export function getDefaultStorageProvider(): StorageProvider {
  try {
    return getStorageProvider();
  } catch {
    if (process.env.NODE_ENV === "production") {
      throw new Error("Cloudflare R2 é obrigatório em produção.");
    }
    if (!localFallbackProvider) {
      localFallbackProvider = new LocalDevStorageProvider();
    }
    return localFallbackProvider;
  }
}
