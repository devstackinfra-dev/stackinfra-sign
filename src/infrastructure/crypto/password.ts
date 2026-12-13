import { hash, verify } from "@node-rs/argon2";

const ARGON2_OPTIONS = {
  // 2 = Algorithm.Argon2id (valor literal para compatibilidade com isolatedModules)
  algorithm: 2,
  memoryCost: 19_456, // 19 MiB (OWASP minimum recommended for Argon2id)
  timeCost: 2,
  parallelism: 1,
} as const;

export async function hashPassword(plainPassword: string): Promise<string> {
  return hash(plainPassword, ARGON2_OPTIONS);
}

export async function verifyPassword(
  storedHash: string,
  plainPassword: string,
): Promise<boolean> {
  if (!storedHash || !plainPassword) return false;
  try {
    return await verify(storedHash, plainPassword);
  } catch {
    return false;
  }
}
