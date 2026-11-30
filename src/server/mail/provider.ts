import { configuredValue, deployTarget, requiredBinding } from "../runtime";
import { CloudflareMailProvider, type CloudflareMailBindings } from "./cloudflare";
import type { MailProvider, SmtpMailConfig } from "./types";

export type MailBindings = CloudflareMailBindings & Record<string, unknown>;
export type MailProviderOptions = { smtp: () => SmtpMailConfig | Promise<SmtpMailConfig>; bindings?: MailBindings };

export async function createMailProvider(options: MailProviderOptions): Promise<MailProvider> {
  if (deployTarget() === "cloudflare" || configuredValue("MAIL_DRIVER") === "cloudflare") {
    const bindings = options.bindings ?? {
      MAIL_API_URL: configuredValue("MAIL_API_URL"),
      MAIL_API_TOKEN: configuredValue("MAIL_API_TOKEN"),
      MAIL_FROM: configuredValue("MAIL_FROM"),
    };
    return new CloudflareMailProvider({
      ...bindings,
      MAIL_API_URL: bindings.MAIL_API_URL ?? requiredBinding<string>(bindings, "MAIL_API_URL"),
      MAIL_API_TOKEN: bindings.MAIL_API_TOKEN ?? requiredBinding<string>(bindings, "MAIL_API_TOKEN"),
      MAIL_FROM: bindings.MAIL_FROM ?? requiredBinding<string>(bindings, "MAIL_FROM"),
    });
  }
  const { SmtpMailProvider } = await import("./smtp");
  return new SmtpMailProvider(options.smtp);
}
