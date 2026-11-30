import { getDatabase } from "./db/provider";
import { getKeyProvider } from "./keys/provider";
import { decryptWeb, encryptWeb } from "./crypto-web";
import { defaultMailSettings, mailSettingsInput, type MailSettings, type MailSettingsInput } from "../lib/mail-settings";
import { createMailProvider } from "./mail/provider";
import type { SmtpMailConfig } from "./mail/types";

export const MAIL_SETTINGS_KEY = "mail_settings";
type Stored = Omit<MailSettings, "hasPassword"> & { encryptedPassword: string };

async function stored(): Promise<Stored> {
  const row = await (await getDatabase()).first<{ value: string }>("SELECT value FROM settings WHERE key = ?", [MAIL_SETTINGS_KEY]);
  if (!row?.value) { const { hasPassword: _, ...defaults } = defaultMailSettings; void _; return { ...defaults, encryptedPassword: "" }; }
  return JSON.parse(row.value) as Stored;
}

async function smtpConfig(config: Stored): Promise<SmtpMailConfig> {
  let password = "";
  if (config.encryptedPassword) {
    const key = await (await getKeyProvider()).getMailSettingsKey();
    try { password = await decryptWeb(config.encryptedPassword, key, MAIL_SETTINGS_KEY); }
    finally { key.fill(0); }
  }
  const { encryptedPassword: _, ...smtp } = config;
  void _;
  return { ...smtp, password };
}

export async function getMailSettingsAsync(): Promise<MailSettings> {
  const { encryptedPassword, ...value } = await stored();
  return { ...value, hasPassword: !!encryptedPassword };
}

export async function mailConfiguredAsync() {
  const config = await stored();
  return config.enabled && !!config.host && !!config.from;
}

export async function registrationEmailVerificationEnabledAsync() {
  const config = await getMailSettingsAsync();
  return config.enabled && !!config.host && !!config.from && (!config.username || config.hasPassword);
}

export async function saveMailSettingsAsync(input: MailSettingsInput) {
  const { password, clearPassword, ...value } = mailSettingsInput.parse(input);
  const old = await stored();
  let encryptedPassword = old.encryptedPassword;
  if (clearPassword) encryptedPassword = "";
  else if (password) {
    const key = await (await getKeyProvider()).getMailSettingsKey();
    try { encryptedPassword = await encryptWeb(password, key, MAIL_SETTINGS_KEY); }
    finally { key.fill(0); }
  }
  const serialized = JSON.stringify({ ...value, encryptedPassword });
  await (await getDatabase()).execute("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [MAIL_SETTINGS_KEY, serialized]);
  return getMailSettingsAsync();
}

export async function sendNotificationAsync(to: string, subject: string, text: string) {
  const config = await stored();
  const provider = await createMailProvider({ smtp: () => smtpConfig(config) });
  await provider.send({ to, subject, text });
}
