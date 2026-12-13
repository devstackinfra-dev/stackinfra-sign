import crypto from "node:crypto";
import { z } from "zod";

export const registerSchema = z.object({
  name: z.string().trim().min(2, "Nome deve ter pelo menos 2 caracteres.").max(120),
  email: z.string().trim().email("E-mail inválido.").max(254),
  password: z
    .string()
    .min(8, "Senha deve ter pelo menos 8 caracteres.")
    .max(128, "Senha excede o limite de 128 caracteres."),
  organizationName: z
    .string()
    .trim()
    .min(2, "Nome da organização deve ter pelo menos 2 caracteres.")
    .max(120),
});

export const loginSchema = z.object({
  email: z.string().trim().email("E-mail inválido.").max(254),
  password: z.string().min(1, "Senha obrigatória.").max(128),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function buildTenantSlug(organizationName: string): string {
  const base = organizationName
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 42);

  const suffix = crypto.randomBytes(3).toString("hex");
  return `${base || "org"}-${suffix}`;
}
