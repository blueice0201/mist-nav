import { decryptWeb, encryptWeb } from "./crypto-web";

export const SYNC_CREDENTIAL_KEY_CONTEXT = "sync:credential-key";

const curve = { name: "ECDH", namedCurve: "P-256" } as const;
const hkdfSalt = new TextEncoder().encode("mist-sync-credential");

function bufferSource(bytes: Uint8Array) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function bytesToBase64(bytes: Uint8Array) {
  let text = "";
  for (let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(text);
}

function base64ToBytes(value: string) {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) throw new Error("同步密文无效");
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function fieldInfo(field: "password" | "totp" | "login", sourceId: number) {
  return new TextEncoder().encode(`mist:sync:v1:${field}:${sourceId}`);
}

async function importPrivate(pkcs8: Uint8Array) {
  return crypto.subtle.importKey("pkcs8", bufferSource(pkcs8), curve, false, ["deriveBits"]);
}

async function importPublic(spki: Uint8Array) {
  return crypto.subtle.importKey("spki", bufferSource(spki), curve, false, []);
}

async function aesKey(privateKey: CryptoKey, publicKey: CryptoKey, field: "password" | "totp" | "login", sourceId: number) {
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256);
  const base = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
  const raw = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: hkdfSalt, info: fieldInfo(field, sourceId) }, base, 256);
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function syncContentHash(value: unknown) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function sha256Bytes(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest("SHA-256", bufferSource(bytes));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function createCredentialKeyPair(accountKey: Uint8Array) {
  const pair = await crypto.subtle.generateKey(curve, true, ["deriveBits"]);
  const credentialPublicKey = bytesToBase64(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)));
  const privateKey = bytesToBase64(new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey)));
  return { credentialPublicKey, credentialPrivateKey: await encryptWeb(privateKey, accountKey, SYNC_CREDENTIAL_KEY_CONTEXT) };
}

export async function openCredentialPrivateKey(stored: string, accountKey: Uint8Array) {
  return decryptWeb(stored, accountKey, SYNC_CREDENTIAL_KEY_CONTEXT);
}

export async function sealSyncSecret(plaintext: string, recipientPublicKey: string, field: "password" | "totp" | "login", sourceId: number) {
  const recipient = await importPublic(base64ToBytes(recipientPublicKey));
  const ephemeral = await crypto.subtle.generateKey(curve, true, ["deriveBits"]);
  const key = await aesKey(ephemeral.privateKey, recipient, field, sourceId);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: fieldInfo(field, sourceId), tagLength: 128 }, key, new TextEncoder().encode(plaintext)));
  const payload = encrypted.subarray(0, -16);
  const tag = encrypted.subarray(-16);
  const epk = bytesToBase64(new Uint8Array(await crypto.subtle.exportKey("spki", ephemeral.publicKey)));
  return ["v1", epk, bytesToBase64(iv), bytesToBase64(tag), bytesToBase64(payload)].join(".");
}

export async function openSyncSecret(sealed: string, privateKeyPkcs8: string, field: "password" | "totp" | "login", sourceId: number) {
  const [version, epk, ivText, tagText, payloadText] = sealed.split(".");
  if (version !== "v1" || !epk || !ivText || !tagText || !payloadText) throw new Error("同步密文无效");
  const key = await aesKey(await importPrivate(base64ToBytes(privateKeyPkcs8)), await importPublic(base64ToBytes(epk)), field, sourceId);
  const iv = base64ToBytes(ivText);
  const tag = base64ToBytes(tagText);
  const payload = base64ToBytes(payloadText);
  const encrypted = new Uint8Array(payload.length + tag.length);
  encrypted.set(payload);
  encrypted.set(tag, payload.length);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: fieldInfo(field, sourceId), tagLength: 128 }, key, encrypted);
  return new TextDecoder().decode(plain);
}
