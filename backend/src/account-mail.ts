import { appendFile } from "node:fs/promises";
import nodemailer from "nodemailer";

const localMailFile = new URL("../auth-mail.local", import.meta.url);

export function createAccountMailer() {
  const smtpUser = process.env.SMTP_USER?.trim();
  const smtpPass = process.env.SMTP_PASS?.trim();
  const smtpHost = process.env.SMTP_HOST?.trim();
  const key = process.env.RESEND_API_KEY?.trim();
  const from = process.env.ACCOUNT_EMAIL_FROM?.trim();

  if (key && from) {
    return async (to: string, subject: string, link: string) => {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to: [to], subject, text: `${subject}\n\n${link}\n\nIf you didn't request this, you can ignore this email.` }),
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error(`Account mail failed with status ${response.status}`);
    };
  }

  if (smtpUser && smtpPass) {
    const configuredPort = Number(process.env.SMTP_PORT ?? 465);
    const port = Number.isInteger(configuredPort) && configuredPort > 0 && configuredPort <= 65535 ? configuredPort : 465;
    const transporter = nodemailer.createTransport(
      smtpHost
        ? {
            host: smtpHost,
            port,
            secure: port === 465,
            requireTLS: port !== 465,
            auth: { user: smtpUser, pass: smtpPass },
            connectionTimeout: 10000,
            greetingTimeout: 10000,
            socketTimeout: 10000,
          }
        : {
            service: "gmail",
            auth: { user: smtpUser, pass: smtpPass },
            connectionTimeout: 10000,
            greetingTimeout: 10000,
            socketTimeout: 10000,
          },
    );
    const sender = from || `Linkory <${smtpUser}>`;

    return async (to: string, subject: string, link: string) => {
      await transporter.sendMail({
        from: sender,
        to,
        subject,
        text: `${subject}\n\n${link}\n\nIf you didn't request this, you can ignore this email.`,
      });
    };
  }

  const hasPartialConfig = Boolean(smtpUser || smtpPass || smtpHost || process.env.SMTP_PORT?.trim() || key || from);
  if (process.env.NODE_ENV === "production" || hasPartialConfig) return undefined;

  return async (to: string, subject: string, link: string) => {
    await appendFile(localMailFile, JSON.stringify({ to, subject, link }) + "\n", { mode: 0o600 });
  };
}
