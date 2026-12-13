import type { EmailMessage } from "./email-provider";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function buildSignerInviteEmail(input: {
  to: string;
  signerName: string;
  envelopeTitle: string;
  signingUrl: string;
  expiresAtIso: string;
  idempotencyKey?: string;
}): EmailMessage {
  const safeName = escapeHtml(input.signerName);
  const safeTitle = escapeHtml(input.envelopeTitle);
  const safeUrl = escapeHtml(input.signingUrl);

  return {
    to: input.to,
    subject: `StackSign — Documento aguardando sua assinatura: ${input.envelopeTitle}`,
    template: "signer_invite",
    idempotencyKey: input.idempotencyKey,
    text: `Olá ${input.signerName},\n\nVocê foi convidado para assinar eletronicamente o documento "${input.envelopeTitle}".\n\nAcesse seu link individual de assinatura:\n${input.signingUrl}\n\nValidade do link: ${input.expiresAtIso}\n\nClassificação: assinatura eletrônica simples com verificação por código OTP enviado ao seu e-mail.\n`,
    html: `<div style="font-family:sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a">
      <h2 style="margin-top:0">StackSign — Convite para Assinatura</h2>
      <p>Olá <strong>${safeName}</strong>,</p>
      <p>O documento <strong>${safeTitle}</strong> está aguardando sua assinatura eletrônica.</p>
      <p style="margin:24px 0"><a href="${safeUrl}" style="background:#0f172a;color:#fff;padding:12px 20px;border-radius:6px;text-decoration:none;display:inline-block">Revisar e Assinar Documento</a></p>
      <p style="font-size:12px;color:#475569">Validade do link: ${escapeHtml(input.expiresAtIso)}. Este fluxo realiza assinatura eletrônica simples mediante confirmação por código OTP.</p>
    </div>`,
  };
}

export function buildSignerOtpEmail(input: {
  to: string;
  signerName: string;
  envelopeTitle: string;
  otpCode: string;
  expiresMinutes: number;
  idempotencyKey?: string;
}): EmailMessage {
  const safeName = escapeHtml(input.signerName);
  const safeTitle = escapeHtml(input.envelopeTitle);

  return {
    to: input.to,
    subject: `StackSign — Seu código de verificação para assinatura`,
    template: "signer_otp",
    idempotencyKey: input.idempotencyKey,
    text: `Olá ${input.signerName},\n\nSeu código de verificação de uso único para assinar "${input.envelopeTitle}" é: ${input.otpCode}\n\nEste código expira em ${input.expiresMinutes} minutos e nunca deve ser compartilhado.\n`,
    html: `<div style="font-family:sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a">
      <h2 style="margin-top:0">Código de Verificação — StackSign</h2>
      <p>Olá <strong>${safeName}</strong>,</p>
      <p>Utilize o código abaixo para confirmar seu acesso à assinatura de <strong>${safeTitle}</strong>:</p>
      <div style="font-size:32px;font-weight:700;letter-spacing:6px;padding:16px;background:#f1f5f9;border-radius:8px;text-align:center;margin:20px 0">${escapeHtml(input.otpCode)}</div>
      <p style="font-size:12px;color:#475569">Código de uso único válido por ${input.expiresMinutes} minutos.</p>
    </div>`,
  };
}

export function buildAccountVerificationEmail(input: {
  to: string;
  userName: string;
  verificationUrl: string;
  idempotencyKey?: string;
}): EmailMessage {
  const safeName = escapeHtml(input.userName);
  const safeUrl = escapeHtml(input.verificationUrl);

  return {
    to: input.to,
    subject: `StackSign — Confirme o e-mail da sua conta`,
    template: "account_email_verification",
    idempotencyKey: input.idempotencyKey,
    text: `Olá ${input.userName},\n\nConfirme o endereço de e-mail da sua conta StackSign para habilitar a aceitação de convites de organização:\n${input.verificationUrl}\n`,
    html: `<div style="font-family:sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a">
      <h2 style="margin-top:0">Confirmação de E-mail — StackSign</h2>
      <p>Olá <strong>${safeName}</strong>,</p>
      <p>Clique no botão abaixo para verificar o e-mail da sua conta:</p>
      <p style="margin:24px 0"><a href="${safeUrl}" style="background:#0f172a;color:#fff;padding:12px 20px;border-radius:6px;text-decoration:none;display:inline-block">Confirmar E-mail</a></p>
    </div>`,
  };
}
