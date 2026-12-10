import { bytesToBase64, bytesToHex } from "./byte-encoding";

export type AesMode = "AES-GCM" | "AES-CBC";

// One Web Crypto request can fill up to 65,536 bytes.
export const maxHexLength = 131072;

export function randomHex(length: number) {
  if (!Number.isSafeInteger(length) || length < 1 || length > maxHexLength) {
    throw new Error(`请输入 1 至 ${maxHexLength} 之间的整数`);
  }
  const bytes = crypto.getRandomValues(new Uint8Array(Math.ceil(length / 2)));
  return bytesToHex(bytes).slice(0, length);
}

function webCrypto() {
  if (!globalThis.crypto?.subtle) throw new Error("生成密钥需要支持 Web Crypto 的浏览器，请通过 HTTPS 或 localhost 打开");
  return crypto.subtle;
}

export async function generateAes(mode: AesMode) {
  const subtle = webCrypto();
  const key = await subtle.generateKey({ name: mode, length: 256 }, true, ["encrypt", "decrypt"]);
  return new Uint8Array(await subtle.exportKey("raw", key));
}

function pem(label: string, buffer: ArrayBuffer) {
  const lines = bytesToBase64(new Uint8Array(buffer)).match(/.{1,64}/g) ?? [];
  return [`-----BEGIN ${label}-----`, ...lines, `-----END ${label}-----`, ""].join("\n");
}

export async function generateRsa(modulusLength: number) {
  const subtle = webCrypto();
  const pair = await subtle.generateKey({
    name: "RSA-OAEP", hash: "SHA-256", modulusLength, publicExponent: new Uint8Array([1, 0, 1]),
  }, true, ["encrypt", "decrypt"]);
  const [publicKeyDer, privateKeyDer] = await Promise.all([
    subtle.exportKey("spki", pair.publicKey), subtle.exportKey("pkcs8", pair.privateKey),
  ]);
  return {
    publicKey: pem("PUBLIC KEY", publicKeyDer),
    privateKey: pem("PRIVATE KEY", privateKeyDer),
    publicKeyDer,
    privateKeyDer,
  };
}
