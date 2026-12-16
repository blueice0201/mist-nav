import type { MailMessage, MailProvider } from "./types";

export type CloudflareMailBindings = {
  MAIL_API_URL?: string;
  MAIL_API_TOKEN?: string;
  MAIL_FROM?: string;
} & Record<string, unknown>;

export class CloudflareMailProvider implements MailProvider {
  constructor(private readonly bindings: CloudflareMailBindings) {}

  async send(message: MailMessage) {
    const endpoint = this.bindings.MAIL_API_URL;
    const token = this.bindings.MAIL_API_TOKEN;
    const from = this.bindings.MAIL_FROM;
    if (!endpoint || !token || !from) throw new Error("Cloudflare 邮件服务未配置");
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ from, to: message.to, subject: message.subject, text: message.text }),
    });
    if (!response.ok) throw new Error(`Cloudflare 邮件服务请求失败（${response.status}）`);
  }
}
