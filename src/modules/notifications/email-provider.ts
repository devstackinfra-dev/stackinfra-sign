import crypto from "node:crypto";
import nodemailer, { type Transporter } from "nodemailer";

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  template: string;
  idempotencyKey?: string;
}

export interface EmailSendResult {
  messageId: string;
  provider: "smtp" | "console_fake";
}

export interface EmailProvider {
  sendEmail(message: EmailMessage): Promise<EmailSendResult>;
}

export interface CapturedEmail {
  id: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  template: string;
  idempotencyKey?: string;
  sentAt: string;
}

const globalForEmailInbox = globalThis as unknown as {
  __stacksignCapturedTestEmails?: CapturedEmail[];
};

const capturedInbox: CapturedEmail[] = (globalForEmailInbox.__stacksignCapturedTestEmails ??= []);

export function getCapturedTestEmails(): readonly CapturedEmail[] {
  return capturedInbox;
}

export function clearCapturedTestEmails(): void {
  capturedInbox.length = 0;
}

export class ConsoleFakeEmailProvider implements EmailProvider {
  async sendEmail(message: EmailMessage): Promise<EmailSendResult> {
    const messageId = `fake-${crypto.randomUUID()}`;
    if (process.env.NODE_ENV !== "production") {
      capturedInbox.push({
        id: messageId,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        template: message.template,
        idempotencyKey: message.idempotencyKey,
        sentAt: new Date().toISOString(),
      });
      if (capturedInbox.length > 200) {
        capturedInbox.shift();
      }
    }
    // Regra de segurança: NUNCA registrar OTP, tokens ou conteúdo sensível em logs
    console.info(
      JSON.stringify({
        event: "email.sent.console_fake",
        provider: "console_fake",
        template: message.template,
        messageId,
      }),
    );
    return { messageId, provider: "console_fake" };
  }
}

export class SmtpEmailProvider implements EmailProvider {
  private readonly transporter: Transporter;
  private readonly from: string;

  constructor(config: {
    host: string;
    port: number;
    user?: string;
    password?: string;
    from: string;
    secure?: boolean;
  }) {
    this.from = config.from;
    this.transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure ?? config.port === 465,
      auth: config.user ? { user: config.user, pass: config.password ?? "" } : undefined,
    });
  }

  async sendEmail(message: EmailMessage): Promise<EmailSendResult> {
    const info = await this.transporter.sendMail({
      from: this.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      headers: message.idempotencyKey
        ? { "X-Idempotency-Key": message.idempotencyKey }
        : undefined,
    });
    return {
      messageId: info.messageId || `smtp-${crypto.randomUUID()}`,
      provider: "smtp",
    };
  }
}

let activeProvider: EmailProvider | null = null;

export function setEmailProviderForTests(provider: EmailProvider | null): void {
  activeProvider = provider;
}

export function getEmailProvider(): EmailProvider {
  if (activeProvider) return activeProvider;

  const host = process.env.EMAIL_PROVIDER_HOST?.trim();
  const port = Number(process.env.EMAIL_PROVIDER_PORT ?? 587);
  const from = process.env.EMAIL_FROM?.trim() || "StackSign <no-reply@sign.stackinfra.com.br>";

  if (host) {
    activeProvider = new SmtpEmailProvider({
      host,
      port: Number.isFinite(port) && port > 0 ? port : 587,
      user: process.env.EMAIL_PROVIDER_USER?.trim() || undefined,
      password: process.env.EMAIL_PROVIDER_PASSWORD || undefined,
      from,
    });
    return activeProvider;
  }

  activeProvider = new ConsoleFakeEmailProvider();
  return activeProvider;
}
