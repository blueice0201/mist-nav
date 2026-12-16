import { createHash, timingSafeEqual } from "node:crypto";

// 成功输入两步验证码后，浏览器保留此 Cookie，在锁定后解锁时可只验证密码。
// 密码修改或停用两步验证会让令牌失效（令牌中绑定了 verifier 与 totpSecret）。
export const DEVICE_COOKIE = "mist_device";
export const DEVICE_TTL = 30 * 24 * 60 * 60 * 1000; // 30 天

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

// 组装令牌：用户ID.过期时间戳.SHA256(用户ID.过期时间戳.密钥)
export function makeDeviceToken(userId: number, secret: string) {
  const expires = Date.now() + DEVICE_TTL;
  return `${userId}.${expires}.${digest(`${userId}.${expires}.${secret}`)}`;
}

// 密钥绑定当前凭据与两步验证状态，密码或两步设置变更后旧令牌自动失效。
export function deviceSecret(user: { verifier: string; totpSecret: string | null }) {
  return `${user.verifier}:${user.totpSecret ?? ""}`;
}

export function parseDeviceToken(token: string | null | undefined, secret: string): number | null {
  if (!token) return null;
  const [rawId, rawExpires, rawDigest] = token.split(".");
  if (!rawId || !rawExpires || !rawDigest) return null;
  const userId = Number(rawId);
  const expires = Number(rawExpires);
  if (!Number.isInteger(userId) || userId <= 0 || !Number.isFinite(expires) || expires <= Date.now()) return null;
  const expected = digest(`${userId}.${expires}.${secret}`);
  if (rawDigest.length !== expected.length) return null;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(rawDigest)) ? userId : null;
}
