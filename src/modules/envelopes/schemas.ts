import { z } from "zod";
import { ENVELOPE_STATUSES, SIGNATURE_FIELD_TYPES, SIGNING_ORDERS } from "@/infrastructure/database";

export const createSignerInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(255),
  auth_method: z.enum(["email_otp"]).default("email_otp"),
  order: z.number().int().min(1).max(100).optional(),
});

export const createEnvelopeSchema = z.object({
  title: z.string().trim().min(1).max(255),
  external_reference: z.string().trim().max(128).nullable().optional(),
  signing_order: z.enum(SIGNING_ORDERS).default("sequential"),
  expires_at: z.string().datetime({ offset: true }).nullable().optional(),
  signers: z.array(createSignerInputSchema).max(50).optional(),
});

export const updateEnvelopeSchema = z.object({
  title: z.string().trim().min(1).max(255).optional(),
  external_reference: z.string().trim().max(128).nullable().optional(),
  signing_order: z.enum(SIGNING_ORDERS).optional(),
  expires_at: z.string().datetime({ offset: true }).nullable().optional(),
});

export const attachDocumentSchema = z.object({
  document_id: z.string().uuid(),
});

export const updateSignerSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  email: z.string().trim().email().max(255).optional(),
  order: z.number().int().min(1).max(100).optional(),
});

export const createFieldSchema = z
  .object({
    document_id: z.string().uuid(),
    signer_id: z.string().uuid(),
    field_type: z.enum(SIGNATURE_FIELD_TYPES).default("signature"),
    page_number: z.number().int().min(1).max(5000),
    position_x: z.number().min(0).max(1),
    position_y: z.number().min(0).max(1),
    width: z.number().gt(0).max(1),
    height: z.number().gt(0).max(1),
    required: z.boolean().default(true),
  })
  .refine((d) => d.position_x + d.width <= 1.000001 && d.position_y + d.height <= 1.000001, {
    message: "Coordenadas do campo ultrapassam os limites normalizados (0..1) da página.",
  });

export const updateFieldSchema = z.object({
  field_type: z.enum(SIGNATURE_FIELD_TYPES).optional(),
  page_number: z.number().int().min(1).max(5000).optional(),
  position_x: z.number().min(0).max(1).optional(),
  position_y: z.number().min(0).max(1).optional(),
  width: z.number().gt(0).max(1).optional(),
  height: z.number().gt(0).max(1).optional(),
  required: z.boolean().optional(),
});

export const listEnvelopesQuerySchema = z.object({
  status: z.enum(ENVELOPE_STATUSES).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type CreateEnvelopeInput = z.infer<typeof createEnvelopeSchema>;
export type UpdateEnvelopeInput = z.infer<typeof updateEnvelopeSchema>;
export type CreateSignerInput = z.infer<typeof createSignerInputSchema>;
export type UpdateSignerInput = z.infer<typeof updateSignerSchema>;
export type CreateFieldInput = z.infer<typeof createFieldSchema>;
export type UpdateFieldInput = z.infer<typeof updateFieldSchema>;
