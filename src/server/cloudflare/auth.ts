import { getSiteSettingsRuntime } from "../site-settings-runtime";
import { AppError } from "../app-error";
import { parseDeviceToken, deviceSecret } from "../device-trust";
import { cloudflareDatabase, parseJson } from "./db";
import { bytesToHex, hexToBytes, deriveKeysUniversal, randomBytesUniversal, verifyTotpUniversal, createRecoveryCodesUniversal, recoveryCodeHashUniversal } from "../crypto-universal";
import { decryptWeb, encryptWeb } from "../crypto-web";
import { cloudflareKeyProvider } from "./context";
import { unwrapSessionKeyUniversal, wrapSessionKeyUniversal } from "../session/crypto-universal";
import type { RegisterInput, ProfileInput, PreferencesInput, AccountInfoInput } from "../../lib/account";
import { spacePassword } from "../../lib/account";
import type { UserProfile } from "../../lib/types";

export const COOKIE = "mist_session";
const IDLE = 30 * 60 * 1000;
const SESSION_TTL = 12 * 60 * 60 * 1000;
const tokenHash = async (value: string) => bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value) as BufferSource)));
const factorContext = (authRef: string) => `account:totp:${authRef}`;
const unlockedNotesContext = (userId: number) => `session:unlocked-notes:${userId}`;

export type CloudUser = {
  id: number; username: string; email: string; status: 0 | 1; storageQuotaMb: number; storageUsedBytes: number;
  salt: string; verifier: string; passwordResetKey: string; role: "admin" | "user";
  certificateAccess: "disabled" | "enabled"; notesAccess: "disabled" | "enabled"; siteQuickJump: boolean;
  spaceName: string; spaceIcon: string; spaceDescription: string; authRef: string; totpSecret: string | null;
  totpLastStep: number; recoveryCodes: string[]; failures: number; lockedUntil: number; createdAt: number;
};

export type CloudSession = {
  userId: number; key: Uint8Array; lastSeen: number; expiresAt: number; token: string;
  unlockedNotes?: Map<number, string>; pendingTwoFactor?: { encrypted: string; expiresAt: number };
};

function mapUser(row: Record<string, unknown>): CloudUser {
  return {
    id: Number(row.id), username: String(row.username), email: String(row.email ?? ""), status: Number(row.status) as 0 | 1,
    storageQuotaMb: Number(row.storage_quota_mb), storageUsedBytes: Number(row.storage_used_bytes), salt: String(row.salt), verifier: String(row.verifier),
    passwordResetKey: String(row.password_reset_key ?? ""), role: row.role === "admin" ? "admin" : "user",
    certificateAccess: row.certificate_access === "enabled" ? "enabled" : "disabled", notesAccess: row.notes_access === "enabled" ? "enabled" : "disabled",
    siteQuickJump: !!row.site_quick_jump, spaceName: String(row.space_name), spaceIcon: String(row.space_icon), spaceDescription: String(row.space_description),
    authRef: String(row.auth_ref), totpSecret: row.totp_secret ? String(row.totp_secret) : null, totpLastStep: Number(row.totp_last_step ?? -1),
    recoveryCodes: parseJson<string[]>(row.recovery_codes, []), failures: Number(row.failures ?? 0), lockedUntil: Number(row.locked_until ?? 0), createdAt: Number(row.created_at),
  };
}

export function userProfile(user: CloudUser): UserProfile {
  return { id: user.id, username: user.username, role: user.role, email: user.email, certificateAccess: user.certificateAccess,
    notesAccess: user.notesAccess, spaceName: user.spaceName, spaceIcon: user.spaceIcon, spaceDescription: user.spaceDescription,
    twoFactorEnabled: !!user.totpSecret, siteQuickJump: user.siteQuickJump };
}

export async function initialized() {
  return !!(await (await cloudflareDatabase()).first("SELECT id FROM users LIMIT 1"));
}

export async function getUser(id: number) {
  const row = await (await cloudflareDatabase()).first<Record<string, unknown>>("SELECT * FROM users WHERE id = ?", [id]);
  return row ? mapUser(row) : null;
}

export async function getUserByUsername(username: string) {
  const row = await (await cloudflareDatabase()).first<Record<string, unknown>>("SELECT * FROM users WHERE username = ?", [username]);
  return row ? mapUser(row) : null;
}

export async function assertActiveSession(session: CloudSession) {
  if (Date.now() > session.expiresAt || Date.now() - session.lastSeen > IDLE) throw new AppError("空间已锁定，请重新登录", 401);
  const user = await getUser(session.userId);
  if (!user || user.status !== 1) throw new AppError("空间已锁定，请重新登录", 401);
  return user;
}

async function restoreUnlockedNotes(session: CloudSession, encrypted: unknown) {
  if (!encrypted) return;
  try {
    const value = JSON.parse(await decryptWeb(String(encrypted), session.key, unlockedNotesContext(session.userId))) as Record<string, unknown>;
    const grants = new Map<number, string>();
    for (const [id, requirement] of Object.entries(value)) if (/^\d+$/.test(id) && typeof requirement === "string") grants.set(Number(id), requirement);
    if (grants.size) session.unlockedNotes = grants;
  } catch { /* stale grants are ignored */ }
}

async function persistedUnlockedNotes(session: CloudSession) {
  if (!session.unlockedNotes?.size) return null;
  return encryptWeb(JSON.stringify(Object.fromEntries(session.unlockedNotes)), session.key, unlockedNotesContext(session.userId));
}

export async function sessionFor(token?: string, touch = true): Promise<CloudSession | null> {
  if (!token) return null;
  const database = await cloudflareDatabase();
  const id = await tokenHash(token);
  const row = await database.first<Record<string, unknown>>(
    "SELECT user_id, encrypted_key, last_seen, expires_at, pending_two_factor, unlocked_notes FROM sessions WHERE id = ?", [id],
  );
  if (!row) return null;
  const now = Date.now();
  if (now > Number(row.expires_at) || now - Number(row.last_seen) > IDLE) { await database.execute("DELETE FROM sessions WHERE id = ?", [id]); return null; }
  const user = await getUser(Number(row.user_id));
  if (!user || user.status !== 1) { await database.execute("DELETE FROM sessions WHERE id = ?", [id]); return null; }
  let key: Uint8Array;
  try { key = await unwrapSessionKeyUniversal(user.id, String(row.encrypted_key), await cloudflareKeyProvider()); } catch { await database.execute("DELETE FROM sessions WHERE id = ?", [id]); return null; }
  const session: CloudSession = { userId: user.id, key, lastSeen: Number(row.last_seen), expiresAt: Number(row.expires_at), token };
  if (row.pending_two_factor) { try { session.pendingTwoFactor = JSON.parse(String(row.pending_two_factor)); } catch { /* ignore */ } }
  await restoreUnlockedNotes(session, row.unlocked_notes);
  if (touch) { session.lastSeen = now; await database.execute("UPDATE sessions SET last_seen = ? WHERE id = ?", [now, id]); }
  return session;
}

export async function persistSession(session: CloudSession) {
  const database = await cloudflareDatabase();
  await database.execute("UPDATE sessions SET last_seen = ?, expires_at = ?, pending_two_factor = ?, unlocked_notes = ? WHERE id = ?", [
    session.lastSeen, session.expiresAt, session.pendingTwoFactor ? JSON.stringify(session.pendingTwoFactor) : null,
    await persistedUnlockedNotes(session), await tokenHash(session.token),
  ]);
}

export async function lockSession(token?: string) {
  if (!token) return;
  const database = await cloudflareDatabase();
  await database.execute("DELETE FROM sessions WHERE id = ?", [await tokenHash(token)]);
}

async function createSession(userId: number, key: Uint8Array) {
  const database = await cloudflareDatabase();
  const userCount = await database.first<{ count: number }>("SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?", [userId]);
  if (Number(userCount?.count ?? 0) >= 20) throw new AppError("会话过多，请退出其他设备后重试", 429);
  const token = crypto.randomUUID(); const now = Date.now(); const expiresAt = now + SESSION_TTL;
  await database.execute("INSERT INTO sessions (id, user_id, encrypted_key, last_seen, expires_at, pending_two_factor, unlocked_notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
    await tokenHash(token), userId, await wrapSessionKeyUniversal(userId, key, await cloudflareKeyProvider()), now, expiresAt, null, null, now,
  ]);
  return token;
}

export async function register(input: RegisterInput, setup = false) {
  const database = await cloudflareDatabase();
  if (setup ? await initialized() : !(await (await getSiteSettingsRuntime()).registrationOpen)) throw new AppError(setup ? "管理员已创建，请登录" : "当前未开放注册", 403);
  if (await getUserByUsername(input.username)) throw new AppError("该账号已被使用", 409);
  const salt = bytesToHex(randomBytesUniversal(32));
  const { key, verifier } = await deriveKeysUniversal(input.password, salt);
  const authRef = crypto.randomUUID();
  const master = await (await cloudflareKeyProvider()).getPasswordResetKey();
  const wrapped = await encryptWeb(bytesToHex(key), master, `account:password-reset:${authRef}:${salt}:${verifier}`);
  master.fill(0);
  const userId = await database.execute(
    "INSERT INTO users (username, email, status, salt, verifier, password_reset_key, role, certificate_access, notes_access, site_quick_jump, space_name, space_icon, space_description, auth_ref, totp_last_step, recovery_codes, failures, locked_until, created_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, -1, ?, 0, 0, ?)",
    [input.username, input.email ?? "", salt, verifier, wrapped, setup ? "admin" : "user", setup ? "enabled" : "disabled", setup ? "enabled" : "disabled", input.spaceName, input.spaceIcon, input.spaceDescription ?? "", authRef, JSON.stringify([]), Date.now()],
  );
  const id = Number(userId.lastInsertRowid);
  try {
    return await createSession(id, key);
  } catch (error) {
    await database.execute("DELETE FROM users WHERE id = ?", [id]);
    throw error;
  }
}

export async function login(username: string, password: string, code?: string, deviceToken?: string) {
  const user = await getUserByUsername(username);
  const salt = user?.salt ?? "0".repeat(64);
  const { key, verifier } = await deriveKeysUniversal(password, salt);
  if (!user || user.status !== 1 || Date.now() < user.lockedUntil || verifier !== user.verifier) throw new AppError("账号或密码不正确，或暂时被锁定，请稍后重试", 401);
  if (user.totpSecret) {
    if (!code) {
      const trusted = deviceToken ? await parseDeviceToken(deviceToken, deviceSecret(user)) : null;
      if (!trusted || trusted !== user.id) throw new AppError("请输入验证器中的 6 位验证码，或使用恢复码", 400, "TWO_FACTOR_REQUIRED");
    } else if (!(await verifyFactor(user, key, code))) throw new AppError("验证码无效或已使用，请使用下一组验证码或恢复码", 401);
  }
  const database = await cloudflareDatabase();
  await database.execute("UPDATE users SET failures = 0, locked_until = 0 WHERE id = ?", [user.id]);
  return createSession(user.id, key);
}

export async function updateProfile(userId: number, input: ProfileInput) {
  const database = await cloudflareDatabase();
  await database.execute("UPDATE users SET email = COALESCE(?, email), space_name = ?, space_icon = ?, space_description = ? WHERE id = ?", [input.email ?? null, input.spaceName, input.spaceIcon, input.spaceDescription, userId]);
  const user = await getUser(userId); if (!user) throw new AppError("账号不存在", 404); return userProfile(user);
}

export async function updateAccount(userId: number, input: AccountInfoInput) {
  const database = await cloudflareDatabase();
  const existing = await getUserByUsername(input.username); if (existing && existing.id !== userId) throw new AppError("该账号已被使用，请换一个用户名", 409);
  await database.execute("UPDATE users SET username = ?, email = ? WHERE id = ?", [input.username, input.email, userId]);
  const user = await getUser(userId); if (!user) throw new AppError("账号不存在", 404); return userProfile(user);
}

export async function updatePreferences(userId: number, input: PreferencesInput) {
  await (await cloudflareDatabase()).execute("UPDATE users SET site_quick_jump = ? WHERE id = ?", [input.siteQuickJump ? 1 : 0, userId]);
  const user = await getUser(userId); if (!user) throw new AppError("账号不存在", 404); return userProfile(user);
}

export async function requireAdmin(userId: number) {
  const user = await getUser(userId); if (!user || user.role !== "admin") throw new AppError("没有管理员权限", 403); return user;
}
export async function requireNotesAccess(userId: number) {
  const user = await getUser(userId); if (!user || user.notesAccess !== "enabled") throw new AppError("笔记功能尚未授权，请联系管理员", 403, "NOTES_ACCESS_DENIED"); return user;
}
export async function hasCertificateAccess(userId: number) {
  const user = await getUser(userId); return !!user && user.certificateAccess === "enabled";
}
export { AppError };
function factorCodeKind(code: string) { return /^\d{6}$/.test(code) ? "totp" : "recovery" as const; }
async function verifyRecoveryCode(user: CloudUser, code: string) {
  const hash = await recoveryCodeHashUniversal(String(user.id), code);
  const index = user.recoveryCodes.indexOf(hash);
  if (index < 0) return false;
  user.recoveryCodes.splice(index, 1);
  await (await cloudflareDatabase()).execute("UPDATE users SET recovery_codes = ? WHERE id = ?", [JSON.stringify(user.recoveryCodes), user.id]);
  return true;
}
async function verifyFactor(user: CloudUser, key: Uint8Array, code: string) {
  if (factorCodeKind(code) === "recovery") return verifyRecoveryCode(user, code);
  if (!user.totpSecret) return false;
  const secret = await decryptWeb(user.totpSecret, key, factorContext(user.authRef));
  const step = await verifyTotpUniversal(secret, code, user.totpLastStep);
  if (step === null) return false;
  await (await cloudflareDatabase()).execute("UPDATE users SET totp_last_step = ? WHERE id = ?", [step, user.id]);
  return true;
}
function createTotpSecret() {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bytes = randomBytesUniversal(20);
  let buffer = 0; let bits = 0; let output = "";
  for (const byte of bytes) { buffer = (buffer << 8) | byte; bits += 8; while (bits >= 5) { bits -= 5; output += alphabet[(buffer >>> bits) & 31]; } }
  if (bits) output += alphabet[(buffer << (5 - bits)) & 31];
  return output;
}
async function invalidateOtherSessions(session: CloudSession) {
  await (await cloudflareDatabase()).execute("DELETE FROM sessions WHERE user_id = ? AND id <> ?", [session.userId, await tokenHash(session.token)]);
}
export async function reauthenticate(session: CloudSession, password: string) {
  const user = await getUser(session.userId); if (!user) throw new AppError("账号不存在", 404);
  const derived = await deriveKeysUniversal(password, user.salt);
  const valid = derived.verifier === user.verifier; derived.key.fill(0);
  if (!valid) throw new AppError("当前账号密码不正确", 401);
  return user;
}
export async function changePassword(session: CloudSession, currentPassword: string, password: string) {
  await reauthenticate(session, currentPassword);
  const user = await getUser(session.userId); if (!user) throw new AppError("账号不存在", 404);
  const next = spacePassword.parse(password); const salt = bytesToHex(randomBytesUniversal(32)); const derived = await deriveKeysUniversal(next, salt);
  const database = await cloudflareDatabase(); const oldKey = session.key; const newKey = derived.key;
  const credentials = await database.query<Record<string, unknown>>("SELECT id, encrypted, crypto_ref FROM credentials WHERE user_id = ?", [user.id]);
  for (const row of credentials) {
    const value = await decryptWeb(String(row.encrypted), oldKey, String(row.crypto_ref));
    await database.execute("UPDATE credentials SET encrypted = ?, updated_at = ? WHERE id = ? AND user_id = ?", [await encryptWeb(value, newKey, String(row.crypto_ref)), Date.now(), row.id, user.id]);
  }
  const sites = await database.query<Record<string, unknown>>("SELECT id, totp_secret, totp_ref, login_encrypted, login_ref FROM sites WHERE user_id = ? AND (totp_secret IS NOT NULL OR login_encrypted IS NOT NULL)", [user.id]);
  for (const row of sites) {
    if (row.totp_secret) {
      const secret = await decryptWeb(String(row.totp_secret), oldKey, `site:totp:${row.totp_ref}`);
      await database.execute("UPDATE sites SET totp_secret = ? WHERE id = ? AND user_id = ?", [await encryptWeb(secret, newKey, `site:totp:${row.totp_ref}`), row.id, user.id]);
    }
    if (row.login_encrypted) {
      const secret = await decryptWeb(String(row.login_encrypted), oldKey, `site:login:${row.login_ref}`);
      await database.execute("UPDATE sites SET login_encrypted = ? WHERE id = ? AND user_id = ?", [await encryptWeb(secret, newKey, `site:login:${row.login_ref}`), row.id, user.id]);
    }
  }
  const master = await (await cloudflareKeyProvider()).getPasswordResetKey();
  const wrapped = await encryptWeb(bytesToHex(newKey), master, `account:password-reset:${user.authRef}:${salt}:${derived.verifier}`); master.fill(0);
  await database.execute("UPDATE users SET salt = ?, verifier = ?, password_reset_key = ? WHERE id = ?", [salt, derived.verifier, wrapped, user.id]);
  oldKey.fill(0); session.key = newKey; await invalidateOtherSessions(session); await persistSession(session);
  return userProfile((await getUser(user.id))!);
}
export async function adminResetPassword(userId: number, password: string) {
  const user = await getUser(userId); if (!user) throw new AppError("用户不存在", 404);
  const next = spacePassword.parse(password); const salt = bytesToHex(randomBytesUniversal(32)); const derived = await deriveKeysUniversal(next, salt);
  const master = await (await cloudflareKeyProvider()).getPasswordResetKey();
  let oldKey: Uint8Array;
  try { oldKey = hexToBytes(await decryptWeb(user.passwordResetKey, master, `account:password-reset:${user.authRef}:${user.salt}:${user.verifier}`)); }
  catch { master.fill(0); derived.key.fill(0); throw new AppError("用户旧密码密钥不可用，无法安全重置密码", 409); }
  master.fill(0);
  const database = await cloudflareDatabase();
  const credentials = await database.query<Record<string, unknown>>("SELECT id, encrypted, crypto_ref FROM credentials WHERE user_id = ?", [userId]);
  for (const row of credentials) { const value = await decryptWeb(String(row.encrypted), oldKey, String(row.crypto_ref)); await database.execute("UPDATE credentials SET encrypted=?,updated_at=? WHERE id=? AND user_id=?", [await encryptWeb(value, derived.key, String(row.crypto_ref)), Date.now(), row.id, userId]); }
  const sites = await database.query<Record<string, unknown>>("SELECT id,totp_secret,totp_ref,login_encrypted,login_ref FROM sites WHERE user_id=? AND (totp_secret IS NOT NULL OR login_encrypted IS NOT NULL)", [userId]);
  for (const row of sites) {
    if (row.totp_secret) { const secret = await decryptWeb(String(row.totp_secret), oldKey, `site:totp:${row.totp_ref}`); await database.execute("UPDATE sites SET totp_secret=? WHERE id=? AND user_id=?", [await encryptWeb(secret, derived.key, `site:totp:${row.totp_ref}`), row.id, userId]); }
    if (row.login_encrypted) { const secret = await decryptWeb(String(row.login_encrypted), oldKey, `site:login:${row.login_ref}`); await database.execute("UPDATE sites SET login_encrypted=? WHERE id=? AND user_id=?", [await encryptWeb(secret, derived.key, `site:login:${row.login_ref}`), row.id, userId]); }
  }
  oldKey.fill(0);
  const resetMaster = await (await cloudflareKeyProvider()).getPasswordResetKey(); const wrapped = await encryptWeb(bytesToHex(derived.key), resetMaster, `account:password-reset:${user.authRef}:${salt}:${derived.verifier}`); resetMaster.fill(0);
  await database.execute("UPDATE users SET salt=?,verifier=?,password_reset_key=? WHERE id=?", [salt, derived.verifier, wrapped, userId]);
  derived.key.fill(0); await database.execute("DELETE FROM sessions WHERE user_id=?", [userId]); return userProfile((await getUser(userId))!);
}
export async function unwrapAccountKey(user: { authRef: string; salt: string; verifier: string; passwordResetKey: string }) {
  if (!user.passwordResetKey) throw new AppError("接收账号还不能保存加密内容", 409, "SYNC_KEY_UNAVAILABLE");
  const master = await (await cloudflareKeyProvider()).getPasswordResetKey();
  try { return hexToBytes(await decryptWeb(user.passwordResetKey, master, `account:password-reset:${user.authRef}:${user.salt}:${user.verifier}`)); }
  catch { throw new AppError("接收账号还不能保存加密内容", 409, "SYNC_KEY_UNAVAILABLE"); }
  finally { master.fill(0); }
}
export async function startTwoFactor(session: CloudSession, password: string) {
  const user = await reauthenticate(session, password); if (user.totpSecret) throw new AppError("两步验证已经开启", 409);
  const secret = createTotpSecret(); const encrypted = await encryptWeb(secret, session.key, factorContext(user.authRef));
  session.pendingTwoFactor = { encrypted, expiresAt: Date.now() + 10 * 60 * 1000 }; await persistSession(session);
  const issuer = encodeURIComponent((await getSiteSettingsRuntime()).title); const label = encodeURIComponent(`${user.username}@${(await getSiteSettingsRuntime()).title}`);
  return { secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}`, expiresAt: session.pendingTwoFactor.expiresAt };
}
export async function confirmTwoFactor(session: CloudSession, code: string) {
  await assertActiveSession(session); const user = await getUser(session.userId); if (!user || !session.pendingTwoFactor || Date.now() > session.pendingTwoFactor.expiresAt) throw new AppError("验证器绑定已过期，请重新开始", 409);
  const secret = await decryptWeb(session.pendingTwoFactor.encrypted, session.key, factorContext(user.authRef)); const step = await verifyTotpUniversal(secret, code, -1); if (step === null) throw new AppError("验证码无效，请重试", 400);
  const recovery = await createRecoveryCodesUniversal(String(user.id)); const encrypted = await encryptWeb(secret, session.key, factorContext(user.authRef));
  await (await cloudflareDatabase()).execute("UPDATE users SET totp_secret = ?, totp_last_step = ?, recovery_codes = ? WHERE id = ?", [encrypted, step, JSON.stringify(recovery.hashes), user.id]);
  delete session.pendingTwoFactor; await invalidateOtherSessions(session); await persistSession(session); return { user: userProfile((await getUser(user.id))!), recoveryCodes: recovery.codes };
}
export async function manageTwoFactor(session: CloudSession, password: string, code: string, disable: boolean) {
  await reauthenticate(session, password); const user = await getUser(session.userId); if (!user || !user.totpSecret) throw new AppError("两步验证尚未开启", 409);
  if (!(await verifyFactor(user, session.key, code))) throw new AppError("验证码无效或已使用，请使用下一组验证码或恢复码", 401);
  const database = await cloudflareDatabase();
  if (disable) await database.execute("UPDATE users SET totp_secret = NULL, totp_last_step = -1, recovery_codes = '[]' WHERE id = ?", [user.id]);
  else { const recovery = await createRecoveryCodesUniversal(String(user.id)); await database.execute("UPDATE users SET recovery_codes = ? WHERE id = ?", [JSON.stringify(recovery.hashes), user.id]); await invalidateOtherSessions(session); await persistSession(session); return { user: userProfile((await getUser(user.id))!), recoveryCodes: recovery.codes }; }
  await invalidateOtherSessions(session); await persistSession(session); return { user: userProfile((await getUser(user.id))!), recoveryCodes: [] };
}