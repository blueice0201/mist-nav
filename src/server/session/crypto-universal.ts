import { decryptWeb, encryptWeb } from "../crypto-web";
import type { KeyProvider } from "../keys/types";

const contextFor = (userId: number) => `session:key:${userId}`;

export async function wrapSessionKeyUniversal(userId: number, key: Uint8Array, provider: KeyProvider) {
  if (key.byteLength !== 32) throw new Error("会话密钥无效");
  const wrapKey = await provider.getSessionWrapKey();
  return encryptWeb(bytesToBase64(key), wrapKey, contextFor(userId));
}

export async function unwrapSessionKeyUniversal(userId: number, encrypted: string, provider: KeyProvider) {
  const wrapKey = await provider.getSessionWrapKey();
  try {
    const key = base64ToBytes(await decryptWeb(encrypted, wrapKey, contextFor(userId)));
    if (key.byteLength !== 32) throw new Error("会话密钥无效");
    return key;
  } catch {
    throw new Error("会话密钥无效");
  }
}

function bytesToBase64(value: Uint8Array) {
  let text = "";
  for (let index = 0; index < value.length; index += 0x8000) text += String.fromCharCode(...value.subarray(index, index + 0x8000));
  return btoa(text);
}
function base64ToBytes(value: string) {
  const text = atob(value);
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index);
  return bytes;
}




