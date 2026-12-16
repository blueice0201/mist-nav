import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { normalizeTotpSecret } from "../lib/validation";

export async function deriveKeys(password: string, salt: string) {
  const material = await new Promise<Buffer>((resolve, reject) => {
    scrypt(password, Buffer.from(salt, "hex"), 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (err, key) => err ? reject(err) : resolve(key));
  });
  const key = Buffer.from(material.subarray(0, 32));
  const verifier = createHash("sha256").update(material.subarray(32)).digest("hex");
  material.fill(0);
  return { key, verifier };
}
export function verifyEqual(left: string, right: string) {
  const a = Buffer.from(left, "hex"); const b = Buffer.from(right, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
export function encrypt(value: string, key: Buffer, context: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`mist:v1:${context}`));
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(".");
}
export function decrypt(value: string, key: Buffer, context: string) {
  const [version, iv, tag, payload] = value.split(".");
  if (version !== "v1" || !iv || !tag || !payload) throw new Error("凭据数据格式无效");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  decipher.setAAD(Buffer.from(`mist:v1:${context}`));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(payload, "base64")), decipher.final()]).toString("utf8");
}
export function generateTotp(secret: string, time = Date.now(), digits = 6) {
  const normalized = normalizeTotpSecret(secret);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let buffer = 0; let bits = 0; const bytes: number[] = [];
  for (const char of normalized) {
    buffer = (buffer << 5) | alphabet.indexOf(char); bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((buffer >> bits) & 255); }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(time / 30000)));
  const hmac = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 15;
  const code = ((hmac.readUInt32BE(offset) & 0x7fffffff) % (10 ** digits)).toString().padStart(digits, "0");
  return { code, expiresAt: (Math.floor(time / 30000) + 1) * 30000 };
}

export function createTotpSecret() {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; const bytes = randomBytes(20);
  let buffer = 0; let bits = 0; let output = "";
  for (const byte of bytes) { buffer = (buffer << 8) | byte; bits += 8; while (bits >= 5) { bits -= 5; output += alphabet[(buffer >>> bits) & 31]; } }
  return output;
}
export function verifyTotp(secret: string, code: string, lastStep = -1, time = Date.now()) {
  if (!/^\d{6}$/.test(code)) return null;
  const step = Math.floor(time / 30000);
  for (const offset of [0, -1, 1]) {
    const candidate = step + offset;
    if (candidate <= lastStep || candidate < 0) continue;
    const expected = generateTotp(secret, candidate * 30000).code;
    if (timingSafeEqual(Buffer.from(code), Buffer.from(expected))) return candidate;
  }
  return null;
}
export function recoveryCodeHash(userId: string, code: string) {
  return createHash("sha256").update(`mist:recovery:${userId}:${code.replace(/-/g, "").toLowerCase()}`).digest("hex");
}
export function createRecoveryCodes(userId: string) {
  const codes = Array.from({ length: 10 }, () => randomBytes(10).toString("hex").match(/.{4}/g)!.join("-"));
  return { codes, hashes: codes.map((code) => recoveryCodeHash(userId, code)) };
}
