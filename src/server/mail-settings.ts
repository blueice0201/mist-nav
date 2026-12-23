import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { createKeyFile, readKeyFile } from "./key-file";
import { db } from "./db";
import { settings } from "./schema";
import { encrypt, decrypt } from "./crypto";
import { defaultMailSettings, mailSettingsInput, type MailSettings, type MailSettingsInput } from "../lib/mail-settings";
import { createMailProvider } from "./mail/provider";
import type { SmtpMailConfig } from "./mail/types";

export const MAIL_SETTINGS_KEY = "mail_settings";
type Stored = Omit<MailSettings, "hasPassword"> & { encryptedPassword: string };
function stored(): Stored {
  const value = db().select().from(settings).where(eq(settings.key, MAIL_SETTINGS_KEY)).get()?.value;
  if (!value) { const { hasPassword: _, ...defaults } = defaultMailSettings; void _; return { ...defaults, encryptedPassword: "" }; }
  return JSON.parse(value) as Stored;
}
function mailKey() {
  // A server key allows cron to send mail while all user vaults are locked.
  const key = readKeyFile(".mail-key") ?? createKeyFile(".mail-key", randomBytes(32));
  if (key.length !== 32) { key.fill(0); throw new Error("邮件加密密钥无效"); }
  return key;
}
function smtpConfig(config: Stored): SmtpMailConfig {
  let password = "";
  const key = config.encryptedPassword ? mailKey() : undefined;
  try { password = key ? decrypt(config.encryptedPassword, key, MAIL_SETTINGS_KEY) : ""; }
  finally { key?.fill(0); }
  const { encryptedPassword: _, ...smtp } = config;
  void _;
  return { ...smtp, password };
}
export function getMailSettings(): MailSettings {
  const { encryptedPassword, ...value } = stored();
  return { ...value, hasPassword: !!encryptedPassword };
}
export function mailConfigured() {
  const config = stored();
  return config.enabled && !!config.host && !!config.from;
}
export function saveMailSettings(input: MailSettingsInput) {
  const { password, clearPassword, ...value } = mailSettingsInput.parse(input);
  const old = stored();
  let encryptedPassword = old.encryptedPassword;
  if (clearPassword) encryptedPassword = "";
  else if (password) {
    const key = mailKey();
    try { encryptedPassword = encrypt(password, key, MAIL_SETTINGS_KEY); }
    finally { key.fill(0); }
  }
  db().insert(settings).values({ key: MAIL_SETTINGS_KEY, value: JSON.stringify({ ...value, encryptedPassword }) })
    .onConflictDoUpdate({ target: settings.key, set: { value: JSON.stringify({ ...value, encryptedPassword }) } }).run();
  return getMailSettings();
}
export async function sendNotification(to: string, subject: string, text: string) {
  const provider = await createMailProvider({ smtp: () => smtpConfig(stored()) });
  await provider.send({ to, subject, text });
}



