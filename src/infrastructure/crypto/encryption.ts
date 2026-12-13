import crypto from "node:crypto";

export interface EncryptedPayload {
  keyVersion: number;
  ciphertext: string;
  iv: string;
  authTag: string;
}

function resolveEncryptionKey(rawKey = process.env.APP_ENCRYPTION_KEY): Buffer {
  if (!rawKey || !rawKey.trim()) {
    throw new Error("APP_ENCRYPTION_KEY não configurada no ambiente.");
  }
  const trimmed = rawKey.trim();
  if (/^[a-f0-9]{64}$/i.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  const b64 = Buffer.from(trimmed, "base64");
  if (b64.length === 32) {
    return b64;
  }
  throw new Error("APP_ENCRYPTION_KEY deve ser uma chave de 32 bytes (base64 ou hex de 64 caracteres).");
}

export function encryptDeliverySecret(
  plaintext: string,
  options: { keyVersion?: number; rawKey?: string; aad?: string } = {},
): EncryptedPayload {
  const key = resolveEncryptionKey(options.rawKey);
  const keyVersion = options.keyVersion ?? 1;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  if (options.aad) {
    cipher.setAAD(Buffer.from(options.aad, "utf8"));
  }
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    keyVersion,
    ciphertext: encrypted.toString("base64"),
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64"),
  };
}

export function decryptDeliverySecret(
  payload: EncryptedPayload,
  options: { rawKey?: string; aad?: string } = {},
): string {
  const key = resolveEncryptionKey(options.rawKey);
  const iv = Buffer.from(payload.iv, "base64");
  const authTag = Buffer.from(payload.authTag, "base64");
  const ciphertext = Buffer.from(payload.ciphertext, "base64");

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  if (options.aad) {
    decipher.setAAD(Buffer.from(options.aad, "utf8"));
  }
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString("utf8");
}

export function timingSafeEqualSecret(provided: string | null | undefined, expected: string | null | undefined): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
