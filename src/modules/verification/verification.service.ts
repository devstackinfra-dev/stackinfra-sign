import crypto from "node:crypto";
import { sql } from "drizzle-orm";
import {
  type Database,
  type DatabaseTransaction,
  verificationRecords,
} from "@/infrastructure/database";
import { AuthDomainError } from "@/modules/auth";

export function generateVerificationCode(): string {
  const bytes = crypto.randomBytes(6).toString("hex").toUpperCase();
  return `STK-${bytes.slice(0, 4)}-${bytes.slice(4, 8)}-${bytes.slice(8, 12)}`;
}

export async function createVerificationRecordInTx(
  tx: DatabaseTransaction,
  input: {
    tenantId: string;
    envelopeId: string;
    envelopeStatus: string;
    finalPdfSha256: string;
    completedAt: Date;
  },
): Promise<{ code: string }> {
  const code = generateVerificationCode();
  await tx
    .insert(verificationRecords)
    .values({
      tenantId: input.tenantId,
      envelopeId: input.envelopeId,
      code,
      envelopeStatus: input.envelopeStatus,
      finalPdfSha256: input.finalPdfSha256,
      completedAt: input.completedAt,
    })
    .onConflictDoNothing();

  return { code };
}

export async function lookupPublicVerification(db: Database, rawCode: string) {
  const code = rawCode.trim().toUpperCase();
  if (!code || code.length < 8 || code.length > 64) {
    throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Código de verificação não encontrado.");
  }

  const res = await db.execute(sql`
    SELECT code, envelope_status, final_pdf_sha256, completed_at
    FROM public.verification_lookup_by_code(${code})
  `);

  const row = res.rows[0] as
    | {
        code: string;
        envelope_status: string;
        final_pdf_sha256: string;
        completed_at: string;
      }
    | undefined;

  if (!row) {
    throw new AuthDomainError(404, "RESOURCE_NOT_FOUND", "Código de verificação não encontrado.");
  }

  // Privacidade por padrão: sem PII, CPF, e-mail, IP, conteúdo documental ou trilha detalhada
  return {
    valid: true,
    code: row.code,
    envelope_status: row.envelope_status,
    final_pdf_sha256: row.final_pdf_sha256,
    completed_at: new Date(row.completed_at).toISOString(),
  };
}
