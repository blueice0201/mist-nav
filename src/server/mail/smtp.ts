import nodemailer from "nodemailer";
import type { MailMessage, MailProvider, SmtpMailConfig } from "./types";

export class SmtpMailProvider implements MailProvider {
  constructor(private readonly resolveConfig: () => SmtpMailConfig | Promise<SmtpMailConfig>) {}

  async send(message: MailMessage) {
    const config = await this.resolveConfig();
    if (!config.enabled) throw new Error("邮件功能未启用");
    const transport = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.security === "tls",
      requireTLS: config.security === "starttls",
      ...(config.username ? { auth: { user: config.username, pass: config.password } } : {}),
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });
    try {
      await transport.sendMail({ from: config.from, to: message.to, subject: message.subject, text: message.text, disableFileAccess: true, disableUrlAccess: true });
    } finally {
      transport.close();
    }
  }
}
