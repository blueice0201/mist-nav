import { randomBytes } from "node:crypto";
import { db } from "./db";
import { decrypt, encrypt } from "./crypto";
import { createKeyFile, readKeyFile } from "./key-file";

export type AccountKeyContext = { authRef: string; salt: string; verifier: string };
export function passwordResetContext(user: AccountKeyContext) {
  return `account:password-reset:${user.authRef}:${user.salt}:${user.verifier}`;
}

// The server key is stored separately from SQLite and never enters personal exports.
// Refuse to replace a missing key if any account already depends on it.
function serverKey(create: boolean) {
  const existing = readKeyFile(".password-reset-key");
  if (existing) return validateKey(existing);
  if (!create) throw Object.assign(new Error("Missing password reset key"), { code: "ENOENT" });
  const hasWrappedKeys = db().$client.prepare("SELECT 1 FROM users WHERE password_reset_key <> '' LIMIT 1").get();
  if (hasWrappedKeys) throw new Error("Existing accounts require the missing password reset key");
  return validateKey(createKeyFile(".password-reset-key", randomBytes(32)));
}
function validateKey(key: Buffer) {
  if (key.length !== 32) { key.fill(0); throw new Error("Invalid password reset key"); }
  return key;
}
export function wrapPasswordKey(user: AccountKeyContext, key: Buffer) {
  const master = serverKey(true);
  try { return encrypt(key.toString("hex"), master, passwordResetContext(user)); }
  finally { master.fill(0); }
}
export function unwrapPasswordKey(user: AccountKeyContext & { passwordResetKey: string }) {
  const master = serverKey(false);
  try {
    const value = decrypt(user.passwordResetKey, master, passwordResetContext(user));
    if (!/^[a-f0-9]{64}$/.test(value)) throw new Error("Invalid account reset key");
    return Buffer.from(value, "hex");
  } finally { master.fill(0); }
}
