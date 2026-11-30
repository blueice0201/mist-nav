import { decryptWeb, encryptWeb } from "./crypto-web";
import { getKeyProvider } from "./keys/provider";

export type AccountKeyContext = { authRef: string; salt: string; verifier: string };
export function passwordResetContext(user: AccountKeyContext) {
  return `account:password-reset:${user.authRef}:${user.salt}:${user.verifier}`;
}
function hex(value: Uint8Array) { return Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join(""); }
function fromHex(value: string) {
  if (!/^[a-f0-9]{64}$/i.test(value)) throw new Error("Invalid account reset key");
  const result = new Uint8Array(32);
  for (let index = 0; index < result.length; index++) result[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  return result;
}

export async function wrapPasswordKeyAsync(user: AccountKeyContext, key: Uint8Array) {
  if (key.byteLength !== 32) throw new Error("Invalid account reset key");
  const master = await (await getKeyProvider()).getPasswordResetKey();
  try { return await encryptWeb(hex(key), master, passwordResetContext(user)); }
  finally { master.fill(0); }
}

export async function unwrapPasswordKeyAsync(user: AccountKeyContext & { passwordResetKey: string }) {
  const master = await (await getKeyProvider()).getPasswordResetKey();
  try { return fromHex(await decryptWeb(user.passwordResetKey, master, passwordResetContext(user))); }
  finally { master.fill(0); }
}
