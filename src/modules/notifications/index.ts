import { registerOutboxHandler } from "@/infrastructure/outbox";
import { getEmailProvider } from "./email-provider";
import {
  buildAccountVerificationEmail,
  buildSignerInviteEmail,
  buildSignerOtpEmail,
} from "./templates";

let registered = false;

export function registerNotificationOutboxHandlers(): void {
  if (registered) return;
  registered = true;

  const appUrl = () => (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");

  registerOutboxHandler("signer.invite_requested", async (ctx) => {
    if (!ctx.decryptedSecret) {
      throw Object.assign(new Error("Missing decrypted invite token"), {
        errorCode: "MISSING_SECRET",
        fatal: true,
      });
    }
    const p = ctx.event.payloadJson;
    const signingUrl = `${appUrl()}/signing/${ctx.decryptedSecret}`;
    const msg = buildSignerInviteEmail({
      to: String(p.signer_email ?? ""),
      signerName: String(p.signer_name ?? ""),
      envelopeTitle: String(p.envelope_title ?? ""),
      signingUrl,
      expiresAtIso: String(p.expires_at ?? ""),
      idempotencyKey: ctx.deliveryIdempotencyKey ?? undefined,
    });
    await getEmailProvider().sendEmail(msg);
  });

  registerOutboxHandler("signer.otp_requested", async (ctx) => {
    if (!ctx.decryptedSecret) {
      throw Object.assign(new Error("Missing decrypted OTP"), {
        errorCode: "MISSING_SECRET",
        fatal: true,
      });
    }
    const p = ctx.event.payloadJson;
    const msg = buildSignerOtpEmail({
      to: String(p.signer_email ?? ""),
      signerName: String(p.signer_name ?? ""),
      envelopeTitle: String(p.envelope_title ?? ""),
      otpCode: ctx.decryptedSecret,
      expiresMinutes: Number(p.expires_minutes ?? 10),
      idempotencyKey: ctx.deliveryIdempotencyKey ?? undefined,
    });
    await getEmailProvider().sendEmail(msg);
  });

  registerOutboxHandler("user.email_verification_requested", async (ctx) => {
    if (!ctx.decryptedSecret) {
      throw Object.assign(new Error("Missing decrypted verification token"), {
        errorCode: "MISSING_SECRET",
        fatal: true,
      });
    }
    const p = ctx.event.payloadJson;
    const verificationUrl = `${appUrl()}/verify-email?token=${encodeURIComponent(ctx.decryptedSecret)}`;
    const msg = buildAccountVerificationEmail({
      to: String(p.email ?? ""),
      userName: String(p.name ?? ""),
      verificationUrl,
      idempotencyKey: ctx.deliveryIdempotencyKey ?? undefined,
    });
    await getEmailProvider().sendEmail(msg);
  });
}

export * from "./email-provider";
export * from "./templates";
