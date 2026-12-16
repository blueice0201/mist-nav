import { decrypt, encrypt } from "../crypto";
import { getKeyProvider } from "../keys/provider";
import type { KeyProvider } from "../keys/types";

const SESSION_KEY_CONTEXT = "session:key";
const contextFor = (userId: number) => `${SESSION_KEY_CONTEXT}:${userId}`;

async function sessionWrapKey(provider?: KeyProvider) {
  const key = await (provider ?? await getKeyProvider()).getSessionWrapKey();
  if (key.byteLength !== 32) throw new Error("会话包装密钥无效");
  return Buffer.from(key);
}

export async function wrapSessionKey(userId: number, key: Buffer, provider?: KeyProvider) {
  if (key.length !== 32) throw new Error("会话密钥无效");
  const wrapKey = await sessionWrapKey(provider);
  try {
    return encrypt(key.toString("base64"), wrapKey, contextFor(userId));
  } finally {
    wrapKey.fill(0);
  }
}

export async function unwrapSessionKey(userId: number, encrypted: string, provider?: KeyProvider) {
  const wrapKey = await sessionWrapKey(provider);
  try {
    const key = Buffer.from(decrypt(encrypted, wrapKey, contextFor(userId)), "base64");
    if (key.length !== 32) throw new Error("会话密钥无效");
    return key;
  } catch {
    throw new Error("会话密钥无效");
  } finally {
    wrapKey.fill(0);
  }
}
