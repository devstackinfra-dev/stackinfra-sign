import { z } from "zod";

export const API_KEY_SCOPES = [
  "envelopes:read",
  "envelopes:write",
  "documents:read",
  "documents:write",
  "audit:read",
  "members:read",
  "api_keys:read",
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export const switchTenantSchema = z.object({
  tenantId: z.string().uuid("ID de organização inválido."),
});

export const createApiKeySchema = z.object({
  name: z.string().trim().min(2, "Nome da chave deve ter pelo menos 2 caracteres.").max(100),
  scopes: z
    .array(z.enum(API_KEY_SCOPES))
    .min(1, "Informe pelo menos um escopo.")
    .max(API_KEY_SCOPES.length),
  expiresInDays: z.number().int().min(1).max(365).optional(),
});

export type SwitchTenantInput = z.infer<typeof switchTenantSchema>;
export type CreateApiKeyInput = z.infer<typeof createApiKeySchema>;
