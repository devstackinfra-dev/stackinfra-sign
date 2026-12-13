import { z } from "zod";
import { INVITABLE_ROLES, TENANT_ROLES } from "@/infrastructure/database";

export const createInvitationSchema = z.object({
  email: z.string().trim().email("E-mail inválido.").max(254),
  role: z.enum(INVITABLE_ROLES),
  expiresInDays: z.number().int().min(1).max(30).default(7),
});

export const acceptInvitationSchema = z.object({
  token: z.string().trim().min(16, "Token de convite inválido.").max(256),
});

export const updateMemberSchema = z
  .object({
    role: z.enum(TENANT_ROLES).optional(),
    status: z.enum(["active", "suspended"]).optional(),
  })
  .refine((v) => v.role !== undefined || v.status !== undefined, {
    message: "Informe role ou status para atualização.",
  });

export type CreateInvitationInput = z.infer<typeof createInvitationSchema>;
export type AcceptInvitationInput = z.infer<typeof acceptInvitationSchema>;
export type UpdateMemberInput = z.infer<typeof updateMemberSchema>;
