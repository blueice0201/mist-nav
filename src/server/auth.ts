import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { and, eq, lt, ne } from "drizzle-orm";
import { db, database } from "./db";
import type { DatabaseAdapter } from "./db/types";
import { users, credentials, sites, sessions as sessionRows, emailVerifications as emailVerificationRows } from "./schema";
import { createRecoveryCodes, createTotpSecret, decrypt, deriveKeys, encrypt, recoveryCodeHash, verifyEqual, verifyTotp } from "./crypto";
import { decryptWeb, encryptWeb } from "./crypto-web";
import { getSiteSettings, getSiteSettingsAsync } from "./site-settings";
import type { RegisterInput, ProfileInput, PreferencesInput, AccountInfoInput } from "../lib/account";
import type { UserProfile } from "../lib/types";
import { effectiveNotesAccess } from "../lib/notes";
import { siteLoginContext } from "./site-login";
import { siteTotpContext } from "./site-totp";
import { getMailSettings, mailConfigured, sendNotification } from "./mail-settings";
import { mailConfiguredAsync, registrationEmailVerificationEnabledAsync, sendNotificationAsync } from "./mail-settings-async";
import { wrapPasswordKey } from "./password-reset-key";
import { unwrapPasswordKeyAsync, wrapPasswordKeyAsync } from "./password-reset-key-async";
import { parseDeviceToken, deviceSecret } from "./device-trust";
import { getSessionStore } from "./session/store";
import { unwrapSessionKey, wrapSessionKey } from "./session/crypto";
import { getEmailVerificationStore } from "./email-verification/store";
import { emailVerificationIdForRegistration, emailVerificationIdForUser } from "./email-verification/types";

export type Session = { userId: number; key: Buffer; lastSeen: number; expiresAt: number; token?: string; unlockedNotes?: Map<number, string>; pendingTwoFactor?: { encrypted: string; expiresAt: number } };
type EmailVerification = { email: string; previousEmail: string; hash: string; salt: string; expiresAt: number; retryAt: number; attempts: number; challenge?: string };
type RegistrationEmailVerification = EmailVerification & { challenge: string };
const state = globalThis as typeof globalThis & { mistSessions?: Map<string, Session>; mistSessionTimer?: ReturnType<typeof setInterval>; mistDerivations?: number; mistAuthWindow?: { until: number; count: number; registrations: number }; mistRegistrationEmailWindow?: { until: number; count: number } };
const sessions = state.mistSessions ??= new Map<string, Session>();
const userEmailVerificationId = emailVerificationIdForUser;
const registrationEmailVerificationId = emailVerificationIdForRegistration;
function readEmailVerification(id: string): EmailVerification | RegistrationEmailVerification | undefined {
  const row = db().select().from(emailVerificationRows).where(eq(emailVerificationRows.id, id)).get();
  if (!row) return undefined;
  return { email: row.email, previousEmail: row.previousEmail, hash: row.codeHash, salt: row.salt, challenge: row.challenge ?? undefined, expiresAt: row.expiresAt, retryAt: row.retryAt, attempts: row.attempts };
}
function writeEmailVerification(id: string, value: EmailVerification | RegistrationEmailVerification) {
  const userId = id.startsWith("user:") ? Number(id.slice(5)) : null;
  const values = { id, userId, email: value.email, previousEmail: value.previousEmail, codeHash: value.hash, salt: value.salt, challenge: value.challenge ?? null, expiresAt: value.expiresAt, retryAt: value.retryAt, attempts: value.attempts, createdAt: Date.now() };
  db().insert(emailVerificationRows).values(values).onConflictDoUpdate({ target: emailVerificationRows.id, set: values }).run();
}
function updateEmailVerification(id: string, changes: Partial<{ hash: string; expiresAt: number; retryAt: number; attempts: number }>) {
  const set: Partial<typeof emailVerificationRows.$inferInsert> = {};
  if (changes.hash !== undefined) set.codeHash = changes.hash;
  if (changes.expiresAt !== undefined) set.expiresAt = changes.expiresAt;
  if (changes.retryAt !== undefined) set.retryAt = changes.retryAt;
  if (changes.attempts !== undefined) set.attempts = changes.attempts;
  if (Object.keys(set).length) db().update(emailVerificationRows).set(set).where(eq(emailVerificationRows.id, id)).run();
}
function deleteEmailVerification(id: string) { db().delete(emailVerificationRows).where(eq(emailVerificationRows.id, id)).run(); }
function pruneEmailVerifications() { db().delete(emailVerificationRows).where(lt(emailVerificationRows.expiresAt, Date.now())).run(); }
const EMAIL_CODE_TTL = 10 * 60 * 1000;
const EMAIL_CODE_INTERVAL = 60 * 1000;
export const COOKIE = "mist_session";
const IDLE = 30 * 60 * 1000;
function expired(session: Session) { return Date.now() > session.expiresAt || Date.now() - session.lastSeen > IDLE; }
function prune() {
  for (const [hash, session] of sessions) if (expired(session)) { session.key.fill(0); sessions.delete(hash); }
  pruneEmailVerifications();
}
if (process.env.NODE_ENV !== "production") state.mistSessionTimer ??= setInterval(prune, 60000).unref();
export class AppError extends Error { constructor(message: string, public status = 400, public code?: string) { super(message); } }
export function initialized() { return !!db().select({ id: users.id }).from(users).limit(1).get(); }
export async function initializedAsync(adapter?: DatabaseAdapter) {
  const connection = adapter ?? await database();
  return !!(await connection.first<{ id: number }>("SELECT id FROM users LIMIT 1"));
}
export function getUser(id: number) { return db().select().from(users).where(eq(users.id, id)).get(); }

type AsyncUserRow = {
  id: number; username: string; email: string; status: number; storageQuotaMb: number; storageUsedBytes: number;
  salt: string; verifier: string; passwordResetKey: string; role: "admin" | "user";
  certificateAccess: "disabled" | "enabled"; notesAccess: "disabled" | "enabled"; siteQuickJump: number;
  spaceName: string; spaceIcon: string; spaceDescription: string; authRef: string; totpSecret: string | null;
  totpLastStep: number; recoveryCodes: string | string[]; failures: number; lockedUntil: number; createdAt: number;
};
function parseRecoveryCodes(value: string | string[]) {
  if (Array.isArray(value)) return value.filter((code): code is string => typeof code === "string");
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((code): code is string => typeof code === "string") : [];
  } catch {
    return [];
  }
}
export async function getUserAsync(id: number, adapter?: DatabaseAdapter) {
  const connection = adapter ?? await database();
  const row = await connection.first<AsyncUserRow>(`SELECT
    id, username, email, status, storage_quota_mb AS storageQuotaMb, storage_used_bytes AS storageUsedBytes,
    salt, verifier, password_reset_key AS passwordResetKey, role,
    certificate_access AS certificateAccess, notes_access AS notesAccess, site_quick_jump AS siteQuickJump,
    space_name AS spaceName, space_icon AS spaceIcon, space_description AS spaceDescription,
    auth_ref AS authRef, totp_secret AS totpSecret, totp_last_step AS totpLastStep,
    recovery_codes AS recoveryCodes, failures, locked_until AS lockedUntil, created_at AS createdAt
    FROM users WHERE id = ?`, [id]);
  if (!row) return null;
  return {
    id: row.id, username: row.username, email: row.email, status: row.status as 0 | 1,
    storageQuotaMb: row.storageQuotaMb, storageUsedBytes: row.storageUsedBytes, salt: row.salt,
    verifier: row.verifier, passwordResetKey: row.passwordResetKey, role: row.role,
    certificateAccess: row.certificateAccess, notesAccess: row.notesAccess, siteQuickJump: !!row.siteQuickJump,
    spaceName: row.spaceName, spaceIcon: row.spaceIcon, spaceDescription: row.spaceDescription,
    authRef: row.authRef, totpSecret: row.totpSecret, totpLastStep: row.totpLastStep,
    recoveryCodes: parseRecoveryCodes(row.recoveryCodes), failures: row.failures, lockedUntil: row.lockedUntil,
    createdAt: row.createdAt,
  } satisfies typeof users.$inferSelect;
}
export function userProfile(user: typeof users.$inferSelect): UserProfile {
  const { id, username, email, role, certificateAccess, notesAccess, spaceName, spaceIcon, spaceDescription, siteQuickJump } = user;
  return { id, username, email, role, certificateAccess, notesAccess: effectiveNotesAccess(id, notesAccess), spaceName, spaceIcon, spaceDescription, siteQuickJump, twoFactorEnabled: !!user.totpSecret };
}
export function hasCertificateAccess(userId: number) { return getUser(userId)?.certificateAccess === "enabled"; }
export function requireCertificateAccess(userId: number) {
  if (!hasCertificateAccess(userId)) throw new AppError("证书功能尚未授权，请联系管理员", 403);
}
export function updateProfile(userId: number, input: ProfileInput) {
  const user = getUser(userId);
  if (!user) throw new AppError("账号不存在", 404);
  if (input.email !== undefined) validateEmailChange(user, input.email);
  return db().transaction(() => {
    db().update(users).set(input).where(eq(users.id, userId)).run();
    if (input.email !== undefined && input.email !== user.email) deleteEmailVerification(userEmailVerificationId(userId));
    return userProfile(getUser(userId)!);
  });
}
export function updateAccountInfo(userId: number, input: AccountInfoInput) {
  const existing = db().select({ id: users.id }).from(users).where(eq(users.username, input.username)).get();
  if (existing && existing.id !== userId) throw new AppError("该账号已被使用，请换一个用户名", 409);
  const user = getUser(userId);
  if (!user) throw new AppError("账号不存在", 404);
  validateEmailChange(user, input.email, input.emailCode);
  return db().transaction(() => {
    const updated = db().update(users).set({ username: input.username, email: input.email }).where(eq(users.id, userId)).returning().get();
    if (!updated) throw new AppError("账号不存在", 404);
    if (input.email !== user.email) deleteEmailVerification(userEmailVerificationId(userId));
    return userProfile(updated);
  });
}
export function accountEmailVerificationStatus(userId: number) {
  const verification = readEmailVerification(userEmailVerificationId(userId));
  return { emailVerificationEnabled: mailConfigured(), retryAfter: Math.max(0, Math.ceil(((verification?.retryAt ?? 0) - Date.now()) / 1000)) };
}
const emailCodeHash = (salt: string, code: string) => createHash("sha256").update(`${salt}:${code}`).digest("hex");
export function registrationEmailVerificationEnabled() {
  const config = getMailSettings();
  return config.enabled && !!config.host && !!config.from && (!config.username || config.hasPassword);
}
function requireOpenRegistration() {
  if (!initialized() || !getSiteSettings().registrationOpen) throw new AppError("当前未开放注册", 403);
}
export async function sendRegistrationEmailCode(email: string) {
  requireOpenRegistration();
  if (!registrationEmailVerificationEnabled()) throw new AppError("系统未配置或启用 SMTP，无需验证邮箱", 409, "EMAIL_VERIFICATION_UNAVAILABLE");
  const now = Date.now();
  const emailKey = email.toLowerCase();
  const verificationId = registrationEmailVerificationId(emailKey);
  const previous = readEmailVerification(verificationId) as RegistrationEmailVerification | undefined;
  if (previous && previous.retryAt > now) throw new AppError("验证码发送过于频繁，请稍后重试", 429, "EMAIL_CODE_RATE_LIMITED");
  if (!state.mistRegistrationEmailWindow || state.mistRegistrationEmailWindow.until <= now) state.mistRegistrationEmailWindow = { until: now + EMAIL_CODE_INTERVAL, count: 0 };
  if (state.mistRegistrationEmailWindow.count >= 20) throw new AppError("验证码发送过于频繁，请稍后重试", 429, "EMAIL_CODE_RATE_LIMITED");
  state.mistRegistrationEmailWindow.count++;
  const code = String(randomInt(0, 1000000)).padStart(6, "0");
  const salt = randomBytes(16).toString("hex");
  const verification: RegistrationEmailVerification = { email, previousEmail: "", challenge: randomUUID(), hash: emailCodeHash(salt, code), salt, expiresAt: now + EMAIL_CODE_TTL, retryAt: now + EMAIL_CODE_INTERVAL, attempts: 0 };
  writeEmailVerification(verificationId, verification);
  try {
    await sendNotification(email, `${getSiteSettings().title} · 注册验证码`, `您正在注册个人空间。\n\n验证码：${code}\n\n验证码 10 分钟内有效，请勿向他人透露。`);
    updateEmailVerification(verificationId, { expiresAt: Date.now() + EMAIL_CODE_TTL });
    return { challenge: verification.challenge, retryAfter: Math.max(0, Math.ceil((verification.retryAt - Date.now()) / 1000)) };
  } catch {
    updateEmailVerification(verificationId, { hash: "", expiresAt: verification.retryAt });
    throw new AppError("验证码发送失败，请稍后重试", 502);
  }
}
export async function accountEmailVerificationStatusAsync(userId: number) {
  const verification = await (await getEmailVerificationStore()).get(userEmailVerificationId(userId));
  return { emailVerificationEnabled: await mailConfiguredAsync(), retryAfter: Math.max(0, Math.ceil(((verification?.retryAt ?? 0) - Date.now()) / 1000)) };
}

async function requireOpenRegistrationAsync() {
  const [isInitialized, siteSettings] = await Promise.all([initializedAsync(), getSiteSettingsAsync()]);
  if (!isInitialized || !siteSettings.registrationOpen) throw new AppError("当前未开放注册", 403);
  return siteSettings;
}

export async function sendRegistrationEmailCodeAsync(email: string) {
  const siteSettings = await requireOpenRegistrationAsync();
  if (!await registrationEmailVerificationEnabledAsync()) throw new AppError("系统未配置或启用 SMTP，无需验证邮箱", 409, "EMAIL_VERIFICATION_UNAVAILABLE");
  const now = Date.now();
  const emailKey = email.toLowerCase();
  const verificationId = registrationEmailVerificationId(emailKey);
  const store = await getEmailVerificationStore();
  const previous = await store.get(verificationId);
  if (previous && previous.retryAt > now) throw new AppError("验证码发送过于频繁，请稍后重试", 429, "EMAIL_CODE_RATE_LIMITED");
  if (!state.mistRegistrationEmailWindow || state.mistRegistrationEmailWindow.until <= now) state.mistRegistrationEmailWindow = { until: now + EMAIL_CODE_INTERVAL, count: 0 };
  if (state.mistRegistrationEmailWindow.count >= 20) throw new AppError("验证码发送过于频繁，请稍后重试", 429, "EMAIL_CODE_RATE_LIMITED");
  state.mistRegistrationEmailWindow.count++;
  const code = String(randomInt(0, 1000000)).padStart(6, "0");
  const salt = randomBytes(16).toString("hex");
  const challenge = randomUUID();
  const verification = await store.create({ id: verificationId, email, userId: undefined, previousEmail: "", challenge, codeHash: emailCodeHash(salt, code), salt, expiresAt: now + EMAIL_CODE_TTL, retryAt: now + EMAIL_CODE_INTERVAL, attempts: 0, createdAt: now });
  try {
    await sendNotificationAsync(email, `${siteSettings.title} · 注册验证码`, `您正在注册个人空间。\n\n验证码：${code}\n\n验证码 10 分钟内有效，请勿向他人透露。`);
    await store.update(verificationId, { expiresAt: Date.now() + EMAIL_CODE_TTL });
    return { challenge: verification.challenge, retryAfter: Math.max(0, Math.ceil((verification.retryAt - Date.now()) / 1000)) };
  } catch {
    await store.update(verificationId, { codeHash: "", expiresAt: verification.retryAt });
    throw new AppError("验证码发送失败，请稍后重试", 502);
  }
}

type AsyncAuthUser = NonNullable<Awaited<ReturnType<typeof getUserAsync>>>;

async function validateEmailChangeAsync(user: AsyncAuthUser, email: string, code?: string) {
  if (email === user.email || !await mailConfiguredAsync()) return;
  const verificationId = userEmailVerificationId(user.id);
  const store = await getEmailVerificationStore();
  const verification = await store.get(verificationId);
  if (!code) throw new AppError("邮箱已变更，请输入邮箱验证码", 400, "EMAIL_VERIFICATION_REQUIRED");
  if (!verification || verification.email !== email || verification.previousEmail !== user.email || !verification.codeHash) throw new AppError("请先为当前邮箱获取验证码", 400, "EMAIL_VERIFICATION_REQUIRED");
  if (Date.now() > verification.expiresAt) throw new AppError("邮箱验证码已过期，请重新获取", 400, "EMAIL_VERIFICATION_REQUIRED");
  if (verification.attempts >= 5) throw new AppError("验证码错误次数过多，请重新获取", 400, "EMAIL_VERIFICATION_REQUIRED");
  if (!/^\d{6}$/.test(code) || !verifyEqual(emailCodeHash(verification.salt, code), verification.codeHash)) {
    await store.update(verificationId, { attempts: verification.attempts + 1 });
    throw new AppError("邮箱验证码不正确，请重新输入");
  }
}

export async function updateProfileAsync(userId: number, input: ProfileInput) {
  const user = await getUserAsync(userId);
  if (!user) throw new AppError("账号不存在", 404);
  if (input.email !== undefined) await validateEmailChangeAsync(user, input.email);
  const connection = await database();
  await connection.execute("UPDATE users SET email = ?, space_name = ?, space_icon = ?, space_description = ? WHERE id = ?", [input.email ?? user.email, input.spaceName, input.spaceIcon, input.spaceDescription, userId]);
  if (input.email !== undefined && input.email !== user.email) await (await getEmailVerificationStore()).delete(userEmailVerificationId(userId));
  const updated = await getUserAsync(userId, connection);
  if (!updated) throw new AppError("账号不存在", 404);
  return userProfile(updated);
}

export async function updateAccountInfoAsync(userId: number, input: AccountInfoInput) {
  const connection = await database();
  const existing = await connection.first<{ id: number }>("SELECT id FROM users WHERE username = ?", [input.username]);
  if (existing && existing.id !== userId) throw new AppError("该账号已被使用，请换一个用户名", 409);
  const user = await getUserAsync(userId, connection);
  if (!user) throw new AppError("账号不存在", 404);
  await validateEmailChangeAsync(user, input.email, input.emailCode);
  await connection.execute("UPDATE users SET username = ?, email = ? WHERE id = ?", [input.username, input.email, userId]);
  if (input.email !== user.email) await (await getEmailVerificationStore()).delete(userEmailVerificationId(userId));
  const updated = await getUserAsync(userId, connection);
  if (!updated) throw new AppError("账号不存在", 404);
  return userProfile(updated);
}

export async function sendAccountEmailCodeAsync(session: Session, email: string) {
  const user = await getUserAsync(session.userId);
  if (!user || user.status !== 1 || Date.now() > session.expiresAt) throw new AppError("空间已锁定，请重新登录", 401);
  if (!await mailConfiguredAsync()) throw new AppError("系统未配置或启用 SMTP，无需验证邮箱", 409, "EMAIL_VERIFICATION_UNAVAILABLE");
  if (email === user.email) throw new AppError("邮箱未变更，无需获取验证码");
  const recipient = email || user.email;
  const verificationId = userEmailVerificationId(user.id);
  const store = await getEmailVerificationStore();
  const previous = await store.get(verificationId);
  if (previous && previous.retryAt > Date.now()) throw new AppError("验证码发送过于频繁，请稍后重试", 429, "EMAIL_CODE_RATE_LIMITED");
  const now = Date.now();
  const code = String(randomInt(0, 1000000)).padStart(6, "0");
  const salt = randomBytes(16).toString("hex");
  const verification = await store.create({ id: verificationId, userId: user.id, email, previousEmail: user.email, codeHash: emailCodeHash(salt, code), salt, expiresAt: now + EMAIL_CODE_TTL, retryAt: now + EMAIL_CODE_INTERVAL, attempts: 0, createdAt: now });
  try {
    const siteSettings = await getSiteSettingsAsync();
    await sendNotificationAsync(recipient, `${siteSettings.title} · 邮箱验证码`, `您正在${email ? "修改账号邮箱" : "清空账号邮箱"}。\n\n验证码：${code}\n\n验证码 10 分钟内有效，请勿向他人透露。`);
    const current = await getUserAsync(user.id);
    const persisted = await store.get(verificationId);
    if (!current || current.email !== verification.previousEmail || persisted?.codeHash !== verification.codeHash) throw new AppError("账号邮箱已变更，请重新获取验证码", 409);
    await store.update(verificationId, { expiresAt: Date.now() + EMAIL_CODE_TTL });
    return { retryAfter: Math.max(0, Math.ceil((verification.retryAt - Date.now()) / 1000)), expiresIn: EMAIL_CODE_TTL / 1000 };
  } catch (error) {
    await store.update(verificationId, { codeHash: "" });
    if (error instanceof AppError) throw error;
    throw new AppError("验证码发送失败，请稍后重试", 502);
  }
}

function validateRegistrationEmail({ email, emailCode, emailChallenge }: RegisterInput) {
  if (!registrationEmailVerificationEnabled()) return;
  const fail = (message: string): never => { throw new AppError(message, 400, "REGISTRATION_EMAIL_VERIFICATION_REQUIRED"); };
  if (!email || !emailCode) return fail("请填写注册邮箱和邮箱验证码");
  const verification = readEmailVerification(registrationEmailVerificationId(email.toLowerCase())) as RegistrationEmailVerification | undefined;
  if (!verification || verification.email !== email || verification.challenge !== emailChallenge || !verification.hash) return fail("请先为当前邮箱获取验证码");
  if (Date.now() > verification.expiresAt) return fail("邮箱验证码已过期，请重新获取");
  if (verification.attempts >= 5) return fail("验证码错误次数过多，请重新获取");
  if (!/^\d{6}$/.test(emailCode) || !verifyEqual(emailCodeHash(verification.salt, emailCode), verification.hash)) {
    updateEmailVerification(registrationEmailVerificationId(email.toLowerCase()), { attempts: verification.attempts + 1 });
    return fail("邮箱验证码不正确，请重新输入");
  }
  return verification;
}
export async function sendAccountEmailCode(session: Session, email: string) {
  assertActiveSession(session);
  if (!mailConfigured()) throw new AppError("系统未配置或启用 SMTP，无需验证邮箱", 409, "EMAIL_VERIFICATION_UNAVAILABLE");
  const user = getUser(session.userId)!;
  if (email === user.email) throw new AppError("邮箱未变更，无需获取验证码");
  const recipient = email || user.email;
  const verificationId = userEmailVerificationId(user.id);
  const previous = readEmailVerification(verificationId);
  if (previous && previous.retryAt > Date.now()) throw new AppError("验证码发送过于频繁，请稍后重试", 429, "EMAIL_CODE_RATE_LIMITED");
  const code = String(randomInt(0, 1000000)).padStart(6, "0");
  const salt = randomBytes(16).toString("hex");
  const verification: EmailVerification = { email, previousEmail: user.email, hash: emailCodeHash(salt, code), salt, expiresAt: Date.now() + EMAIL_CODE_TTL, retryAt: Date.now() + EMAIL_CODE_INTERVAL, attempts: 0 };
  writeEmailVerification(verificationId, verification);
  try {
    await sendNotification(recipient, `${getSiteSettings().title} · 邮箱验证码`, `您正在${email ? "修改账号邮箱" : "清空账号邮箱"}。\n\n验证码：${code}\n\n验证码 10 分钟内有效，请勿向他人透露。`);
    assertActiveSession(session);
    if (getUser(user.id)?.email !== verification.previousEmail || readEmailVerification(verificationId)?.hash !== verification.hash) throw new AppError("账号邮箱已变更，请重新获取验证码", 409);
    updateEmailVerification(verificationId, { expiresAt: Date.now() + EMAIL_CODE_TTL });
    return { retryAfter: Math.max(0, Math.ceil((verification.retryAt - Date.now()) / 1000)), expiresIn: EMAIL_CODE_TTL / 1000 };
  } catch (error) {
    updateEmailVerification(verificationId, { hash: "" });
    if (error instanceof AppError) throw error;
    throw new AppError("验证码发送失败，请稍后重试", 502);
  }
}
function validateEmailChange(user: typeof users.$inferSelect, email: string, code?: string) {
  if (email === user.email || !mailConfigured()) return;
  const verification = readEmailVerification(userEmailVerificationId(user.id));
  if (!code) throw new AppError("邮箱已变更，请输入邮箱验证码", 400, "EMAIL_VERIFICATION_REQUIRED");
  if (!verification || verification.email !== email || verification.previousEmail !== user.email || !verification.hash) throw new AppError("请先为当前邮箱获取验证码", 400, "EMAIL_VERIFICATION_REQUIRED");
  if (Date.now() > verification.expiresAt) throw new AppError("邮箱验证码已过期，请重新获取", 400, "EMAIL_VERIFICATION_REQUIRED");
  if (verification.attempts >= 5) throw new AppError("验证码错误次数过多，请重新获取", 400, "EMAIL_VERIFICATION_REQUIRED");
  if (!/^\d{6}$/.test(code) || !verifyEqual(emailCodeHash(verification.salt, code), verification.hash)) {
    updateEmailVerification(userEmailVerificationId(user.id), { attempts: verification.attempts + 1 });
    throw new AppError("邮箱验证码不正确，请重新输入");
  }
}
export function updatePreferences(userId: number, input: PreferencesInput) {
  db().update(users).set({ siteQuickJump: input.siteQuickJump }).where(eq(users.id, userId)).run();
  return userProfile(getUser(userId)!);
}
const tokenHash = (value: string) => createHash("sha256").update(value).digest("hex");
export function sessionFor(token?: string, touch = true): Session | null {
  if (!token) return null;
  const hash = tokenHash(token); const session = sessions.get(hash);
  if (!session) return null;
  if (expired(session) || getUser(session.userId)?.status !== 1) { session.key.fill(0); sessions.delete(hash); return null; }
  rememberPasswordKey(session.userId, session.key);
  if (touch) session.lastSeen = Date.now(); return session;
}
export async function sessionForAsync(token?: string, touch = true): Promise<Session | null> {
  if (!token) return null;
  if (process.env.NODE_ENV !== "production") {
    const cached = sessions.get(tokenHash(token));
    if (cached) {
      const session = sessionFor(token, touch);
      if (session && touch) await (await getSessionStore()).touch(token, session.lastSeen);
      return session;
    }
  }
  const store = await getSessionStore();
  const record = await store.get(token);
  if (!record) return null;
  const user = await getUserAsync(record.userId);
  if (!user || user.status !== 1) { await store.delete(token); return null; }
  const now = Date.now();
  if (now > record.expiresAt || now - record.lastSeen > IDLE) { await store.delete(token); return null; }
  let key: Buffer;
  try { key = await unwrapSessionKey(record.userId, record.encryptedKey); }
  catch { await store.delete(token); return null; }
  const session: Session = { userId: record.userId, key, lastSeen: record.lastSeen, expiresAt: record.expiresAt, token, pendingTwoFactor: record.pendingTwoFactor };
  await restoreUnlockedNotes(session, record.unlockedNotes);
  if (process.env.NODE_ENV !== "production") sessions.set(tokenHash(token), session);
  rememberPasswordKey(session.userId, session.key);
  if (touch) { session.lastSeen = now; await store.touch(token, now); }
  return session;
}
export function lockSession(token?: string) {
  if (!token) return;
  const hash = tokenHash(token); const session = sessions.get(hash);
  session?.key.fill(0); session?.unlockedNotes?.clear(); sessions.delete(hash);
  db().delete(sessionRows).where(eq(sessionRows.id, hash)).run();
}
export async function lockSessionAsync(token?: string) {
  if (!token) return;
  lockSession(token);
  await (await getSessionStore()).delete(token);
}
export function invalidateUserSessions(userId: number) {
  for (const [hash, session] of sessions) if (session.userId === userId) { session.key.fill(0); sessions.delete(hash); }
  db().delete(sessionRows).where(eq(sessionRows.userId, userId)).run();
  deleteEmailVerification(userEmailVerificationId(userId));
}
export function clearEmailVerification(userId: number) { deleteEmailVerification(userEmailVerificationId(userId)); }
async function createSession(userId: number, key: Buffer) {
  prune();
  if (getUser(userId)?.status !== 1) { key.fill(0); throw new AppError("账号已禁用", 403); }
  try { rememberPasswordKey(userId, key); }
  catch (error) { key.fill(0); throw error; }
  if (sessions.size >= 1000 || [...sessions.values()].filter((s) => s.userId === userId).length >= 20) { key.fill(0); throw new AppError("会话过多，请退出其他设备后重试", 429); }
  const now = Date.now();
  const expiresAt = now + 12 * 60 * 60 * 1000;
  let encryptedKey: string;
  try { encryptedKey = await wrapSessionKey(userId, key); }
  catch (error) { key.fill(0); throw error; }
  let token: string;
  try { token = await (await getSessionStore()).create({ userId, encryptedKey, lastSeen: now, expiresAt, createdAt: now }); }
  catch (error) { key.fill(0); throw error; }
  if (process.env.NODE_ENV !== "production") sessions.set(tokenHash(token), { userId, key, lastSeen: now, expiresAt, token });
  return token;
}
const unlockedNotesContext = (userId: number) => `session:unlocked-notes:${userId}`;
async function persistedUnlockedNotes(session: Session) {
  if (!session.unlockedNotes?.size) return null;
  return encryptWeb(JSON.stringify(Object.fromEntries(session.unlockedNotes)), session.key, unlockedNotesContext(session.userId));
}
async function restoreUnlockedNotes(session: Session, encrypted?: string) {
  if (!encrypted) return;
  try {
    const value = JSON.parse(await decryptWeb(encrypted, session.key, unlockedNotesContext(session.userId))) as Record<string, unknown>;
    const grants = new Map<number, string>();
    for (const [id, requirement] of Object.entries(value)) if (/^[0-9]+$/.test(id) && typeof requirement === "string") grants.set(Number(id), requirement);
    if (grants.size) session.unlockedNotes = grants;
  } catch { /* An invalid grant must not invalidate the whole login session. */ }
}

async function persistSession(session: Session) {
  if (!session.token) return;
  const encryptedKey = await wrapSessionKey(session.userId, session.key);
  await (await getSessionStore()).update(session.token, { encryptedKey, lastSeen: session.lastSeen, expiresAt: session.expiresAt, pendingTwoFactor: session.pendingTwoFactor, unlockedNotes: await persistedUnlockedNotes(session) });
}
export async function persistSessionStateAsync(session: Session) {
  if (!session.token) return;
  await (await getSessionStore()).update(session.token, { lastSeen: session.lastSeen, expiresAt: session.expiresAt, pendingTwoFactor: session.pendingTwoFactor, unlockedNotes: await persistedUnlockedNotes(session) });
}
function resetKeyUnavailable() {
  return new AppError("密码恢复密钥不可用，请恢复数据库 keys 目录（旧版本在数据库同目录）中的 .password-reset-key 文件后重试。密码和加密数据未变更。", 409, "PASSWORD_RESET_KEY_UNAVAILABLE");
}
function rememberPasswordKey(userId: number, key: Buffer) {
  const user = getUser(userId)!;
  if (user.passwordResetKey) return;
  let wrapped: string;
  try { wrapped = wrapPasswordKey(user, key); }
  catch { throw resetKeyUnavailable(); }
  db().update(users).set({ passwordResetKey: wrapped }).where(eq(users.id, userId)).run();
}
async function derive(password: string, salt: string) {
  const window = state.mistAuthWindow;
  if (!window || Date.now() >= window.until) state.mistAuthWindow = { until: Date.now() + 60000, count: 0, registrations: 0 };
  if (++state.mistAuthWindow!.count > 120) throw new AppError("登录请求较多，请一分钟后重试", 429);
  if ((state.mistDerivations ?? 0) >= 4) throw new AppError("登录请求较多，请稍后重试", 429);
  state.mistDerivations = (state.mistDerivations ?? 0) + 1;
  try { return await deriveKeys(password, salt); } finally { state.mistDerivations = (state.mistDerivations ?? 1) - 1; }
}
export async function derivePasswordVerifier(password: string, salt: string) {
  const { key, verifier } = await derive(password, salt);
  key.fill(0);
  return verifier;
}
export async function register(input: RegisterInput, setup = false) {
  const allowed = () => {
    if (setup && initialized()) throw new AppError("管理员已创建，请登录", 409);
    if (!setup) requireOpenRegistration();
    if (db().select({ id: users.id }).from(users).where(eq(users.username, input.username)).get()) throw new AppError("该账号已被使用", 409);
  };
  allowed();
  const window = state.mistAuthWindow;
  if (window && Date.now() < window.until && ++window.registrations > 20) throw new AppError("注册请求较多，请一分钟后重试", 429);
  if (!setup) validateRegistrationEmail(input);
  const salt = randomBytes(32).toString("hex");
  const { key, verifier } = await derive(input.password, salt);
  const authRef = randomUUID();
  let userId: number;
  let verification: RegistrationEmailVerification | undefined;
  try {
    allowed();
    userId = db().transaction(() => {
      allowed();
      if (!setup) verification = validateRegistrationEmail(input);
      const { password: _password, emailCode: _code, emailChallenge: _challenge, ...profile } = input; void _password; void _code; void _challenge;
      const created = db().insert(users).values({ ...profile, authRef, salt, verifier, role: setup ? "admin" : "user", certificateAccess: setup ? "enabled" : "disabled", createdAt: Date.now() }).returning({ id: users.id }).get();
      return created.id;
    });
  } catch (error) { key.fill(0); throw error; }
  if (verification) deleteEmailVerification(registrationEmailVerificationId(input.email!.toLowerCase()));
  return await createSession(userId, key);
}
export async function login(username: string, password: string, code?: string, deviceToken?: string) {
  const user = db().select().from(users).where(eq(users.username, username)).get();
  if (user && Date.now() < user.lockedUntil) throw new AppError("账号或密码不正确，或暂时被锁定，请稍后重试", 401);
  const { key, verifier } = await derive(password, user?.salt ?? "0".repeat(64));
  if (!user || !verifyEqual(verifier, user.verifier)) {
    key.fill(0);
    if (user) recordFailure(user.id);
    throw new AppError("账号或密码不正确，或暂时被锁定，请稍后重试", 401);
  }
  try {
    const valid = db().transaction(() => {
      const current = getUser(user.id)!; assertNotLocked(current);
      if (current.status !== 1) throw new AppError("账号已禁用，请联系管理员", 403);
      if (current.salt !== user.salt || current.verifier !== user.verifier) throw new AppError("账号信息已变更，请重新登录", 401);
      if (current.totpSecret && !code) {
        const trusted = deviceToken ? parseDeviceToken(deviceToken, deviceSecret(current)) : null;
        if (!trusted || trusted !== current.id) throw new AppError("请输入验证器中的 6 位验证码，或使用恢复码", 400, "TWO_FACTOR_REQUIRED");
      } else if (current.totpSecret && !consumeFactor(current, key, code!)) return false;
      clearFailures(user.id); return true;
    });
    if (!valid) { recordFailure(user.id); throw new AppError("验证码无效或已使用，请使用下一组验证码或恢复码", 401); }
    return await createSession(user.id, key);
  } catch (error) { key.fill(0); throw error; }
}

type User = typeof users.$inferSelect;
const factorContext = (authRef: string) => `account:totp:${authRef}`;
function assertNotLocked(user: User) { if (Date.now() < user.lockedUntil) throw new AppError("尝试次数过多，请在 5 分钟后重试", 429); }
function recordFailure(userId: number) {
  const user = getUser(userId)!; const failures = user.failures + 1;
  db().update(users).set({ failures: failures % 10, lockedUntil: failures >= 10 ? Date.now() + 300000 : user.lockedUntil }).where(eq(users.id, userId)).run();
}
function clearFailures(userId: number) { db().update(users).set({ failures: 0, lockedUntil: 0 }).where(eq(users.id, userId)).run(); }
function invalidateOtherSessions(session: Session) {
  for (const [hash, other] of sessions) if (other.userId === session.userId && other !== session) { other.key.fill(0); sessions.delete(hash); }
  const currentId = session.token ? tokenHash(session.token) : undefined;
  db().delete(sessionRows).where(currentId
    ? and(eq(sessionRows.userId, session.userId), ne(sessionRows.id, currentId))
    : eq(sessionRows.userId, session.userId)).run();
}
export function assertActiveSession(session: Session) {
  const legacySession = process.env.NODE_ENV !== "production" && session.token ? sessions.get(tokenHash(session.token)) === session : true;
  if (expired(session) || !legacySession || (!session.token && process.env.NODE_ENV === "production") || getUser(session.userId)?.status !== 1) throw new AppError("空间已锁定，请重新登录", 401);
}

// Passwords also derive the vault key. Rotate every ciphertext in one transaction
// so a password change cannot leave credentials or authenticators unreadable.
export async function replaceUserPassword(userId: number, password: string, options: {
  authorize: () => void; applyChanges?: () => void; keepSession?: Session;
}) {
  options.authorize();
  const original = getUser(userId);
  if (!original) throw new AppError("用户不存在", 404);
  let oldKey: Buffer | undefined; let newKey: Buffer | undefined;
  try {
    const unlocked = [...sessions.values()].find((session) => session.userId === userId && !expired(session));
    if (unlocked) oldKey = Buffer.from(unlocked.key);
    else if (original.passwordResetKey) {
      try { oldKey = Buffer.from(await unwrapPasswordKeyAsync(original)); }
      catch { throw resetKeyUnavailable(); }
    }
    const salt = randomBytes(32).toString("hex");
    const derived = await derive(password, salt); newKey = derived.key;
    let passwordResetKey: string;
    try { passwordResetKey = await wrapPasswordKeyAsync({ ...original, salt, verifier: derived.verifier }, newKey); }
    catch { throw resetKeyUnavailable(); }
    options.authorize();
    db().transaction(() => {
      // Apply edits before reading ciphertexts: a factor being cleared does not need re-encryption.
      // The edits roll back along with the password rotation if a later check fails.
      options.applyChanges?.();
      const current = getUser(userId);
      if (!current || current.salt !== original.salt || current.verifier !== original.verifier) throw new AppError("账号信息已变更，请刷新后重试", 409);
      const secrets = db().select().from(credentials).where(eq(credentials.userId, userId)).all();
      const ownedSites = db().select().from(sites).where(eq(sites.userId, userId)).all();
      const authenticators = ownedSites.filter((site) => site.totpSecret);
      const siteLogins = ownedSites.filter((site) => site.loginEncrypted);
      if (!oldKey && (secrets.some((secret) => secret.encrypted) || authenticators.length || siteLogins.length || current.totpSecret)) {
        throw new AppError("该账号尚未建立密码恢复信息，请用户成功登录一次后再重置。密码和已有加密数据未变更。", 409, "PASSWORD_RESET_NOT_READY");
      }
      if (oldKey) {
        for (const secret of secrets) if (secret.encrypted) db().update(credentials).set({ encrypted: encrypt(decrypt(secret.encrypted, oldKey, secret.cryptoRef), newKey!, secret.cryptoRef) }).where(eq(credentials.id, secret.id)).run();
        for (const site of authenticators) db().update(sites).set({ totpSecret: encrypt(decrypt(site.totpSecret!, oldKey, siteTotpContext(site.totpRef)), newKey!, siteTotpContext(site.totpRef)) }).where(eq(sites.id, site.id)).run();
        for (const site of siteLogins) db().update(sites).set({ loginEncrypted: encrypt(decrypt(site.loginEncrypted!, oldKey, siteLoginContext(site.loginRef)), newKey!, siteLoginContext(site.loginRef)) }).where(eq(sites.id, site.id)).run();
        if (current.totpSecret) db().update(users).set({ totpSecret: encrypt(decrypt(current.totpSecret, oldKey, factorContext(current.authRef)), newKey!, factorContext(current.authRef)) }).where(eq(users.id, userId)).run();
      }
      db().update(users).set({ salt, verifier: derived.verifier, passwordResetKey, failures: 0, lockedUntil: 0 }).where(eq(users.id, userId)).run();
    });
    if (options.keepSession) {
      options.keepSession.key.fill(0); options.keepSession.key = Buffer.from(newKey);
      delete options.keepSession.pendingTwoFactor; await persistSession(options.keepSession); invalidateOtherSessions(options.keepSession);
    } else invalidateUserSessions(userId);
    deleteEmailVerification(userEmailVerificationId(userId));
  } finally { oldKey?.fill(0); newKey?.fill(0); }
}
export async function changePassword(session: Session, currentPassword: string, password: string) {
  await reauthenticate(session, currentPassword);
  await replaceUserPassword(session.userId, password, { authorize: () => assertActiveSession(session), keepSession: session });
  return { ok: true };
}
export async function reauthenticate(session: Session, password: string) {
  assertActiveSession(session);
  const user = getUser(session.userId)!; assertNotLocked(user);
  const { key, verifier } = await derive(password, user.salt); key.fill(0);
  // The session or the account password can change while scrypt is running.
  assertActiveSession(session);
  const current = getUser(user.id)!;
  assertNotLocked(current);
  if (current.salt !== user.salt || current.verifier !== user.verifier) throw new AppError("账号密码已更新，请重试", 409);
  if (!verifyEqual(verifier, user.verifier)) { recordFailure(user.id); throw new AppError("当前账号密码不正确"); }
}
function consumeFactor(user: User, key: Buffer, code: string) {
  if (!user.totpSecret) return false;
  if (/^\d{6}$/.test(code)) {
    const step = verifyTotp(decrypt(user.totpSecret, key, factorContext(user.authRef)), code, user.totpLastStep);
    if (step === null) return false;
    db().update(users).set({ totpLastStep: step }).where(eq(users.id, user.id)).run(); return true;
  }
  const hash = recoveryCodeHash(user.authRef, code);
  const index = user.recoveryCodes.findIndex((value) => verifyEqual(value, hash));
  if (index < 0) return false;
  db().update(users).set({ recoveryCodes: user.recoveryCodes.filter((_, i) => i !== index) }).where(eq(users.id, user.id)).run(); return true;
}
export async function startTwoFactor(session: Session, password: string) {
  await reauthenticate(session, password);
  const user = getUser(session.userId)!;
  if (user.totpSecret) throw new AppError("已开启两步验证，请先关闭后再绑定", 409);
  const secret = createTotpSecret();
  session.pendingTwoFactor = { encrypted: encrypt(secret, session.key, factorContext(user.authRef)), expiresAt: Date.now() + 10 * 60000 };
  await persistSessionStateAsync(session);
  const issuer = getSiteSettings().title;
  const uri = `otpauth://totp/${encodeURIComponent(`${issuer}:${user.username}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
  return { secret, uri, expiresAt: session.pendingTwoFactor.expiresAt };
}
export function cancelTwoFactorSetup(session: Session) { delete session.pendingTwoFactor; }
export function enableTwoFactor(session: Session, code: string) {
  assertActiveSession(session);
  const user = getUser(session.userId)!; assertNotLocked(user);
  if (user.totpSecret) throw new AppError("两步验证已开启", 409);
  const pending = session.pendingTwoFactor;
  if (!pending || pending.expiresAt < Date.now()) { delete session.pendingTwoFactor; throw new AppError("绑定已过期，请重新开始"); }
  const step = verifyTotp(decrypt(pending.encrypted, session.key, factorContext(user.authRef)), code);
  if (step === null) { recordFailure(user.id); throw new AppError("验证码不正确，请检查验证器与设备时间"); }
  const { codes, hashes } = createRecoveryCodes(user.authRef);
  db().update(users).set({ totpSecret: pending.encrypted, totpLastStep: step, recoveryCodes: hashes, failures: 0, lockedUntil: 0 }).where(eq(users.id, user.id)).run();
  delete session.pendingTwoFactor; invalidateOtherSessions(session);
  return { user: userProfile(getUser(user.id)!), recoveryCodes: codes };
}
export async function enableTwoFactorAsync(session: Session, code: string) {
  const result = enableTwoFactor(session, code);
  await persistSessionStateAsync(session);
  return result;
}
export async function cancelTwoFactorSetupAsync(session: Session) {
  delete session.pendingTwoFactor;
  await persistSessionStateAsync(session);
}
export async function manageTwoFactor(session: Session, password: string, code: string, disable: boolean) {
  await reauthenticate(session, password);
  const result = db().transaction(() => {
    const user = getUser(session.userId)!; assertNotLocked(user);
    if (!user.totpSecret) throw new AppError("尚未开启两步验证", 409);
    if (!consumeFactor(user, session.key, code)) return null;
    const recovery = disable ? null : createRecoveryCodes(user.authRef);
    db().update(users).set(disable ? { totpSecret: null, totpLastStep: -1, recoveryCodes: [], failures: 0, lockedUntil: 0 } : { recoveryCodes: recovery!.hashes, failures: 0, lockedUntil: 0 }).where(eq(users.id, user.id)).run();
    return { user: userProfile(getUser(user.id)!), recoveryCodes: recovery?.codes ?? [] };
  });
  if (!result) { recordFailure(session.userId); throw new AppError("验证码无效或已使用，请使用下一组验证码或恢复码"); }
  delete session.pendingTwoFactor; invalidateOtherSessions(session); await persistSessionStateAsync(session); return result;
}



