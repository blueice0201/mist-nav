import { scrypt as nodeScrypt } from "node:crypto";
import { normalizeTotpSecret } from "../lib/validation";

const encoder = new TextEncoder();

export function hexToBytes(value: string) {
  if (!/^[0-9a-f]+$/i.test(value) || value.length % 2) throw new Error("无效十六进制数据");
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index++) bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

export function bytesToHex(value: Uint8Array) {
  return Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function bytesToBase64(value: Uint8Array) {
  let text = "";
  for (let index = 0; index < value.length; index += 0x8000) text += String.fromCharCode(...value.subarray(index, index + 0x8000));
  return btoa(text);
}

export function base64ToBytes(value: string) {
  const text = atob(value);
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index);
  return bytes;
}

export async function sha256(value: Uint8Array | string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", (typeof value === "string" ? encoder.encode(value) : value) as BufferSource));
}

export async function hmacSha1(key: Uint8Array, value: Uint8Array) {
  const imported = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", imported, value as BufferSource));
}

const SCRYPT_OPTIONS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 } as const;

function scryptAsync(password: string, salt: Uint8Array) {
  return new Promise<Uint8Array>((resolve, reject) => {
    nodeScrypt(password, salt, 64, SCRYPT_OPTIONS, (error, derived) => error || !derived ? reject(error ?? new Error("密码派生失败")) : resolve(derived));
  });
}

export async function deriveKeysUniversal(password: string, saltHex: string) {
  const material = await scryptAsync(password, hexToBytes(saltHex));
  const key = new Uint8Array(material.subarray(0, 32));
  const verifier = bytesToHex(await sha256(material.subarray(32)));
  material.fill(0);
  return { key, verifier };
}

export async function generateTotpUniversal(secret: string, time = Date.now(), digits = 6) {
  const normalized = normalizeTotpSecret(secret);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let buffer = 0; let bits = 0; const bytes: number[] = [];
  for (const char of normalized) {
    buffer = (buffer << 5) | alphabet.indexOf(char); bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((buffer >> bits) & 255); }
  }
  const counter = new ArrayBuffer(8);
  new DataView(counter).setBigUint64(0, BigInt(Math.floor(time / 30000)));
  const digest = await hmacSha1(new Uint8Array(bytes), new Uint8Array(counter));
  const offset = digest[digest.length - 1] & 15;
  const number = ((digest[offset] & 0x7f) << 24) | (digest[offset + 1] << 16) | (digest[offset + 2] << 8) | digest[offset + 3];
  return { code: String(number % (10 ** digits)).padStart(digits, "0"), expiresAt: (Math.floor(time / 30000) + 1) * 30000 };
}

export async function verifyTotpUniversal(secret: string, code: string, lastStep = -1, time = Date.now()) {
  if (!/^\d{6}$/.test(code)) return null;
  const normalized = normalizeTotpSecret(secret);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let buffer = 0; let bits = 0; const secretBytes: number[] = [];
  for (const char of normalized) {
    buffer = (buffer << 5) | alphabet.indexOf(char); bits += 5;
    if (bits >= 8) { bits -= 8; secretBytes.push((buffer >> bits) & 255); }
  }
  const step = Math.floor(time / 30000);
  for (const offset of [0, -1, 1]) {
    const candidate = step + offset;
    if (candidate <= lastStep || candidate < 0) continue;
    const counter = new ArrayBuffer(8);
    new DataView(counter).setBigUint64(0, BigInt(candidate));
    const digest = await hmacSha1(new Uint8Array(secretBytes), new Uint8Array(counter));
    const dynamicOffset = digest[digest.length - 1] & 15;
    const number = ((digest[dynamicOffset] & 0x7f) << 24) | (digest[dynamicOffset + 1] << 16) | (digest[dynamicOffset + 2] << 8) | digest[dynamicOffset + 3];
    const expected = String(number % 1_000_000).padStart(6, "0");
    if (expected === code) return candidate;
  }
  return null;
}

export function randomBytesUniversal(length: number) {
  const value = new Uint8Array(length);
  crypto.getRandomValues(value);
  return value;
}

export async function recoveryCodeHashUniversal(userId: string, code: string) {
  return bytesToHex(await sha256(`mist:recovery:${userId}:${code.replace(/-/g, "").toLowerCase()}`));
}

export async function createRecoveryCodesUniversal(userId: string) {
  const codes = Array.from({ length: 10 }, () => Array.from(randomBytesUniversal(10), (byte) => byte.toString(16).padStart(2, "0")).join("").match(/.{4}/g)!.join("-"));
  return { codes, hashes: await Promise.all(codes.map((code) => recoveryCodeHashUniversal(userId, code))) };
}

