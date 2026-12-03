import { bytesToHex } from "../crypto-universal";

// 成功输入两步验证码后，浏览器保留此 Cookie，在锁定后解锁时可只验证密码。
export const DEVICE_COOKIE = "mist_device";
export const DEVICE_TTL = 30 * 24 * 60 * 60 * 1000; // 30 天

async function digest(value: string) {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value) as BufferSource)));
}

// 组装令牌：用户ID.过期时间戳.SHA256(用户ID.过期时间戳.密钥)
export async function makeDeviceToken(userId: number, secret: string) {
  const expires = Date.now() + DEVICE_TTL;
  return `${userId}.${expires}.${await digest(`${userId}.${expires}.${secret}`)}`;
}

// 密钥绑定当前凭据与两步验证状态，密码或两步设置变更后旧令牌自动失效。
export function deviceSecret(user: { verifier: string; totpSecret: string | null }) {
  return `${user.verifier}:${user.totpSecret ?? ""}`;
}

function sameBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function parseDeviceToken(token: string | null | undefined, secret: string): Promise<number | null> {
  if (!token) return null;
  const [rawId, rawExpires, rawDigest] = token.split(".");
  if (!rawId || !rawExpires || !rawDigest) return null;
  const userId = Number(rawId);
  const expires = Number(rawExpires);
  if (!Number.isInteger(userId) || userId <= 0 || !Number.isFinite(expires) || expires <= Date.now()) return null;
  const expected = await digest(`${userId}.${expires}.${secret}`);
  if (rawDigest.length !== expected.length) return null;
  return sameBytes(Buffer.from(expected), Buffer.from(rawDigest)) ? userId : null;
}
