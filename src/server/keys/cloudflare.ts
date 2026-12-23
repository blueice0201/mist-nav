import type { KeyProvider } from "./types";
import { assertKey } from "./types";

function fromHex(value: string) {
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index++) bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

function fromBase64(value: string) {
  const decoded = atob(value);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index++) bytes[index] = decoded.charCodeAt(index);
  return bytes;
}

function fromUtf8(value: string) {
  return new TextEncoder().encode(value);
}

function decodeSecret(value: string | Uint8Array | undefined, name: string) {
  if (value instanceof Uint8Array) return assertKey(value, name);
  if (!value) throw new Error(`缺少 Workers Secret: ${name}`);
  const trimmed = value.trim();
  if (/^[0-9a-f]{64}$/i.test(trimmed)) return assertKey(fromHex(trimmed), name);
  if (/^[A-Za-z0-9+/]{43}=?$/.test(trimmed)) {
    const decoded = fromBase64(trimmed);
    if (decoded.length === 32) return assertKey(decoded, name);
  }
  return assertKey(fromUtf8(value), name);
}

export type CloudflareKeyBindings = { PASSWORD_RESET_KEY?: string | Uint8Array; SESSION_WRAP_KEY?: string | Uint8Array; MAIL_SETTINGS_KEY?: string | Uint8Array } & Record<string, unknown>;

export class CloudflareKeyProvider implements KeyProvider {
  constructor(private readonly bindings: CloudflareKeyBindings) {}

  async getPasswordResetKey() { return decodeSecret(this.bindings.PASSWORD_RESET_KEY, "PASSWORD_RESET_KEY"); }
  async getSessionWrapKey() { return decodeSecret(this.bindings.SESSION_WRAP_KEY, "SESSION_WRAP_KEY"); }
  async getMailSettingsKey() { return decodeSecret(this.bindings.MAIL_SETTINGS_KEY, "MAIL_SETTINGS_KEY"); }
}
