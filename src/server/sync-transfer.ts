import { AppError } from "./app-error";
import { decryptWeb, encryptWeb } from "./crypto-web";
import { MAX_CATEGORY_LEVELS } from "../lib/categories";
import { effectiveNotesAccess } from "../lib/notes";
import { PRIVATE_ATTACHMENT_COUNT } from "../lib/private-attachments";
import { MAX_PINNED_SITES } from "../lib/site-limits";
import { STORAGE_MB_BYTES } from "../lib/storage-quota";
import {
  SYNC_ATTACHMENT_MAX_BYTES, SYNC_FORMAT, SYNC_SYSTEM_VERSION_HEADER, SYNC_VERSION,
  syncConnectSchema, syncIngestSchema, syncPresenceSchema, syncPushSchema,
  type SyncCatalog, type SyncIngest, type SyncOwner, type SyncState, type SyncStatus, type SyncTargetUser, type SyncUserList,
} from "../lib/sync";
import { SYSTEM_VERSION } from "../lib/version";
import { normalizeTotpSecret } from "../lib/validation";
import type { DatabaseAdapter } from "./db/types";
import { siteTotpContext } from "./site-totp";
import { createCredentialKeyPair, openCredentialPrivateKey, openSyncSecret, sealSyncSecret, sha256Bytes, syncContentHash } from "./sync-credential";
import { attachmentStorageKey } from "./storage/attachment-key";
import { newStorageKey } from "./storage/keys";
import type { ObjectStorage } from "./storage/types";

export type SyncAccount = { authRef: string; salt: string; verifier: string; passwordResetKey: string };
export type SyncDeps = {
  database: DatabaseAdapter;
  storage: ObjectStorage;
  accountKey: (user: SyncAccount) => Promise<Uint8Array>;
};

type Receiver = SyncAccount & {
  id: number; status: number; spaceName: string; certificateAccess: string; notesAccess: string;
  quotaMb: number; usedBytes: number;
};

const tokenPattern = /^Bearer\s+([A-Za-z0-9_-]{43})$/;
const syncKeyName = "sync_key";
const syncAdminUserId = 1;
type SyncModule = "categories" | "sites" | "certificates" | "notes";

type StoredSyncKey = {
  keyHash: string; keyPrefix: string; createdAt: number; rotatedAt: number | null; lastUsedAt: number | null;
  credentialPublicKey: string; credentialPrivateKey: string;
};
type SitePlain = {
  name: string; description: string; links: string[]; tags: string[]; pinned: boolean; isPublic: boolean; archived: boolean;
  weigh: number; categoryRemoteId: number | null; totpSecret: string | null;
};
type NotePlain = { body: string; title: string; weigh: number; pinned: boolean; archived: boolean; attachments: { name: string; type: string; bytes: Uint8Array }[] };


function parseSyncKey(value: string): StoredSyncKey | null {
  try {
    const parsed = JSON.parse(value) as Partial<StoredSyncKey>;
    if (typeof parsed.keyHash !== "string" || typeof parsed.keyPrefix !== "string" || typeof parsed.createdAt !== "number") return null;
    if (typeof parsed.credentialPublicKey !== "string" || typeof parsed.credentialPrivateKey !== "string") return null;
    return {
      keyHash: parsed.keyHash,
      keyPrefix: parsed.keyPrefix,
      createdAt: parsed.createdAt,
      rotatedAt: typeof parsed.rotatedAt === "number" ? parsed.rotatedAt : null,
      lastUsedAt: typeof parsed.lastUsedAt === "number" ? parsed.lastUsedAt : null,
      credentialPublicKey: parsed.credentialPublicKey,
      credentialPrivateKey: parsed.credentialPrivateKey,
    };
  } catch { return null; }
}

async function readSyncKey(database: DatabaseAdapter) {
  const row = await database.first<{ value: string }>("SELECT value FROM settings WHERE key = ?", [syncKeyName]);
  if (!row) return null;
  const parsed = parseSyncKey(row.value);
  if (parsed) return parsed;
  await database.execute("DELETE FROM settings WHERE key = ?", [syncKeyName]);
  return null;
}

async function writeSyncKey(database: DatabaseAdapter, value: StoredSyncKey) {
  await database.execute(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [syncKeyName, JSON.stringify(value)],
  );
}

function invalidTarget(message: string): never {
  throw new AppError(message, 400, "SYNC_TARGET");
}

function ipv4(host: string) {
  const parts = host.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return null;
  const numbers = parts.map(Number);
  if (numbers.some((part) => part > 255)) return null;
  return numbers;
}

function blockedHost(host: string) {
  if (host === "metadata.google.internal" || host === "metadata.internal" || host === "0.0.0.0") return true;
  if (host.startsWith("fe80:") || host.startsWith("169.254.")) return true;
  const parts = ipv4(host);
  return !!parts && (parts[0] === 169 && parts[1] === 254 || parts.every((part) => part === 0));
}

function insecureAllowed(host: string) {
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") return true;
  if (!host.includes(".")) return /^[a-z0-9-]+$/.test(host);
  const parts = ipv4(host);
  if (!parts) return false;
  const [a, b] = parts;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a === 127;
}

export function assertSyncTarget(input: string) {
  let url: URL;
  try { url = new URL(input.trim()); }
  catch { invalidTarget("请填写对方站点地址，例如 https://nav.example.com"); }
  if (url.username || url.password) invalidTarget("站点地址不能包含账号或密码");
  if (url.protocol !== "https:" && url.protocol !== "http:") invalidTarget("站点地址只支持 HTTP 或 HTTPS");
  const host = url.hostname.toLowerCase();
  if (!host || blockedHost(host)) invalidTarget("这个地址不能作为同步目标");
  if (url.protocol === "http:" && !insecureAllowed(host)) invalidTarget("除本机、局域网和 Docker 内部地址外，请使用 HTTPS");
  url.hash = "";
  url.search = "";
  url.pathname = "/";
  return url;
}

function endpoint(input: string, path: "handshake" | "ingest" | "present" | "users") {
  const url = assertSyncTarget(input);
  url.pathname = `/api/sync/${path}`;
  return url;
}

async function hashToken(secret: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function createToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let text = "";
  for (let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function encodeBase64(bytes: Uint8Array) {
  let text = "";
  for (let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(text);
}

function decodeBase64(value: string) {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) throw new AppError("附件内容无效");
  const expected = Math.floor(value.length * 3 / 4) - (value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0);
  if (expected <= 0 || expected > SYNC_ATTACHMENT_MAX_BYTES) throw new AppError("附件超过 20MB，无法同步", 413, "SYNC_TOO_LARGE");
  let binary = "";
  try { binary = atob(value); }
  catch { throw new AppError("附件内容无效"); }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function insertedId(result: { lastInsertRowid?: number | bigint }) {
  const id = Number(result.lastInsertRowid);
  if (!Number.isSafeInteger(id) || id <= 0) throw new AppError("同步数据没有写入", 500);
  return id;
}

function asFlag(value: unknown) {
  return value === true || value === 1 || value === "1";
}

async function userById(deps: SyncDeps, id: number, missingCode = "SYNC_TARGET_USER_MISSING") {
  const row = await deps.database.first<Record<string, unknown>>(`SELECT id, status, space_name, password_reset_key, auth_ref, salt, verifier,
    certificate_access, notes_access, storage_quota_mb, storage_used_bytes FROM users WHERE id = ?`, [id]);
  if (!row) throw new AppError("目标用户不存在", 404, missingCode);
  if (Number(row.status) !== 1) throw new AppError("目标用户已停用", 403, "SYNC_TARGET_USER_DISABLED");
  return {
    id, status: 1, spaceName: String(row.space_name ?? ""), passwordResetKey: String(row.password_reset_key ?? ""),
    authRef: String(row.auth_ref ?? ""), salt: String(row.salt ?? ""), verifier: String(row.verifier ?? ""),
    certificateAccess: String(row.certificate_access ?? "disabled"), notesAccess: String(row.notes_access ?? "disabled"),
    quotaMb: Number(row.storage_quota_mb ?? 0), usedBytes: Number(row.storage_used_bytes ?? 0),
  } satisfies Receiver;
}

async function receiverFor(deps: SyncDeps, authorization: string | null, targetUserId?: number) {
  const match = authorization && authorization.length < 200 ? tokenPattern.exec(authorization.trim()) : null;
  if (!match) throw new AppError("同步密钥无效", 401, "SYNC_UNAUTHORIZED");
  const stored = await readSyncKey(deps.database);
  if (!stored || stored.keyHash !== await hashToken(match[1])) throw new AppError("同步密钥无效", 401, "SYNC_UNAUTHORIZED");
  await deps.database.execute("UPDATE settings SET value = json_set(value, '$.lastUsedAt', ?) WHERE key = ?", [Date.now(), syncKeyName]);
  return { stored, user: targetUserId === undefined ? null : await userById(deps, targetUserId) };
}

async function adminAccount(deps: SyncDeps) {
  return userById(deps, syncAdminUserId, "SYNC_KEY_UNAVAILABLE");
}

async function openAccount(deps: SyncDeps, user: Receiver) {
  if (!user.passwordResetKey) throw new AppError("接收账号还不能保存加密内容", 409, "SYNC_KEY_UNAVAILABLE");
  try { return await deps.accountKey(user); }
  catch { throw new AppError("接收账号还不能保存加密内容", 409, "SYNC_KEY_UNAVAILABLE"); }
}

async function assertCategoryParent(database: DatabaseAdapter, userId: number, parentId: number | null, ancestors = 0, seen = new Set<number>()) {
  if (parentId === null) return;
  if (seen.has(parentId)) throw new AppError("分类层级无效");
  if (ancestors + 1 > MAX_CATEGORY_LEVELS) throw new AppError(`分类最多支持 ${MAX_CATEGORY_LEVELS} 级`);
  seen.add(parentId);
  const row: Record<string, unknown> | null = await database.first("SELECT parent_id FROM categories WHERE id = ? AND user_id = ?", [parentId, userId]);
  if (!row) throw new AppError("上级分类不存在", 404);
  const next = Number(row.parent_id);
  await assertCategoryParent(database, userId, row.parent_id == null || !Number.isSafeInteger(next) ? null : next, ancestors + 1, seen);
}

async function refreshUsage(database: DatabaseAdapter, user: Receiver) {
  const row = await database.first<Record<string, unknown>>("SELECT storage_quota_mb, storage_used_bytes FROM users WHERE id = ?", [user.id]);
  user.quotaMb = Number(row?.storage_quota_mb ?? user.quotaMb);
  user.usedBytes = Number(row?.storage_used_bytes ?? user.usedBytes);
}

function assertRoom(user: Receiver, growth: number) {
  if (growth <= 0) return;
  if (user.usedBytes + growth > user.quotaMb * STORAGE_MB_BYTES) {
    throw new AppError("接收账号的空间容量不足，无法保存这条笔记", 413, "STORAGE_QUOTA_EXCEEDED");
  }
}

async function insertCategory(deps: SyncDeps, userId: number, item: Extract<SyncIngest, { module: "categories" }>["item"]) {
  await assertCategoryParent(deps.database, userId, item.parentRemoteId);
  const created = await deps.database.execute(
    "INSERT INTO categories (user_id, name, icon, parent_id, weigh) VALUES (?, ?, ?, ?, ?)",
    [userId, item.name, item.icon, item.parentRemoteId, item.weigh],
  );
  const id = insertedId(created);
  if (item.weigh === 0) await deps.database.execute("UPDATE categories SET weigh = ? WHERE id = ? AND user_id = ?", [id, id, userId]);
  return id;
}

async function insertSite(deps: SyncDeps, user: Receiver, item: SitePlain) {
  if (item.categoryRemoteId !== null) {
    const category = await deps.database.first("SELECT id FROM categories WHERE id = ? AND user_id = ?", [item.categoryRemoteId, user.id]);
    if (!category) throw new AppError("站点所属分类不存在", 404);
  }
  const archived = item.archived;
  let pinned = item.pinned && !archived;
  if (pinned) {
    const count = await deps.database.first<Record<string, unknown>>("SELECT COUNT(*) AS total FROM sites WHERE user_id = ? AND pinned = 1", [user.id]);
    if (Number(count?.total ?? 0) >= MAX_PINNED_SITES) pinned = false;
  }
  const needsKey = !!item.totpSecret;
  const account = needsKey ? await openAccount(deps, user) : null;
  try {
    let totpSecret: string | null = null;
    const totpRef = crypto.randomUUID();
    if (item.totpSecret && account) {
      let normalized = "";
      try { normalized = normalizeTotpSecret(item.totpSecret); }
      catch (error) { throw new AppError(error instanceof Error ? error.message : "验证器密钥无效"); }
      totpSecret = normalized ? await encryptWeb(normalized, account, siteTotpContext(totpRef)) : null;
    }
    const now = Date.now();
    const id = insertedId(await deps.database.execute(`INSERT INTO sites (
      name, description, category_id, links, tags, pinned, is_public, archived_at,
      totp_secret, totp_ref, has_totp, weigh, user_id, created_at, updated_at, click_count, check_error, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', 0)`, [
      item.name, item.description, item.categoryRemoteId, JSON.stringify(item.links), JSON.stringify(item.tags),
      pinned ? 1 : 0, !archived && item.isPublic ? 1 : 0, archived ? now : null,
      totpSecret, totpRef, totpSecret ? 1 : 0, item.weigh, user.id, now, now,
    ]));
    if (item.weigh === 0) await deps.database.execute("UPDATE sites SET weigh = ? WHERE id = ? AND user_id = ?", [id, id, user.id]);
    return id;
  } finally { account?.fill(0); }
}

async function insertCertificate(deps: SyncDeps, user: Receiver, item: Extract<SyncIngest, { module: "certificates" }>["item"]) {
  if (user.certificateAccess !== "enabled") throw new AppError("接收账号未开通证书监测，无法保存证书", 403, "CERTIFICATE_ACCESS_DENIED");
  const now = Date.now();
  return insertedId(await deps.database.execute(
    "INSERT INTO certificates (user_id, name, url, notify_email, status, issuer, fingerprint, check_error, created_at, updated_at) VALUES (?, ?, ?, ?, 0, '', '', '', ?, ?)",
    [user.id, item.name, item.url, item.notifyEmail, now, now],
  ));
}

async function updateCategory(deps: SyncDeps, userId: number, id: number, item: Extract<SyncIngest, { module: "categories" }>["item"]) {
  await assertCategoryParent(deps.database, userId, item.parentRemoteId);
  await deps.database.execute("UPDATE categories SET name = ?, icon = ?, parent_id = ?, weigh = ? WHERE id = ? AND user_id = ?", [item.name, item.icon, item.parentRemoteId, item.weigh, id, userId]);
  if (item.weigh === 0) await deps.database.execute("UPDATE categories SET weigh = ? WHERE id = ? AND user_id = ?", [id, id, userId]);
}

async function updateSite(deps: SyncDeps, user: Receiver, id: number, item: SitePlain) {
  const current = await deps.database.first<Record<string, unknown>>("SELECT credential_id, links, pinned, archived_at, totp_ref FROM sites WHERE id = ? AND user_id = ?", [id, user.id]);
  if (!current) throw new AppError("站点不存在", 404);
  if (item.categoryRemoteId !== null) {
    const category = await deps.database.first("SELECT id FROM categories WHERE id = ? AND user_id = ?", [item.categoryRemoteId, user.id]);
    if (!category) throw new AppError("站点所属分类不存在", 404);
  }
  const archived = item.archived;
  let pinned = item.pinned && !archived;
  if (pinned && !asFlag(current.pinned)) {
    const count = await deps.database.first<Record<string, unknown>>("SELECT COUNT(*) AS total FROM sites WHERE user_id = ? AND pinned = 1", [user.id]);
    if (Number(count?.total ?? 0) >= MAX_PINNED_SITES) pinned = false;
  }
  const needsKey = !!item.totpSecret;
  const account = needsKey ? await openAccount(deps, user) : null;
  try {
    let totpSecret: string | null = null;
    const totpRef = String(current.totp_ref || crypto.randomUUID());
    if (item.totpSecret && account) {
      let normalized = "";
      try { normalized = normalizeTotpSecret(item.totpSecret); }
      catch (error) { throw new AppError(error instanceof Error ? error.message : "验证器密钥无效"); }
      totpSecret = normalized ? await encryptWeb(normalized, account, siteTotpContext(totpRef)) : null;
    }
    let previousLinks = "";
    try { previousLinks = JSON.stringify(JSON.parse(String(current.links))); } catch { previousLinks = ""; }
    const linksChanged = previousLinks !== JSON.stringify(item.links);
    const now = Date.now();
    const archivedAt = archived ? (current.archived_at == null ? now : Number(current.archived_at)) : null;
    await deps.database.execute(`UPDATE sites SET name = ?, description = ?, category_id = ?, links = ?, tags = ?, pinned = ?, is_public = ?, archived_at = ?, 
      totp_secret = ?, totp_ref = ?, has_totp = ?,
      weigh = ?, updated_at = ?, status = CASE WHEN ? THEN 0 ELSE status END,
      checked_at = CASE WHEN ? THEN NULL ELSE checked_at END, check_error = CASE WHEN ? THEN '' ELSE check_error END
      WHERE id = ? AND user_id = ?`, [
      item.name, item.description, item.categoryRemoteId, JSON.stringify(item.links), JSON.stringify(item.tags),
      pinned ? 1 : 0, !archived && item.isPublic ? 1 : 0, archivedAt, totpSecret, totpRef, totpSecret ? 1 : 0,
      item.weigh, now,
      linksChanged ? 1 : 0, linksChanged ? 1 : 0, linksChanged ? 1 : 0, id, user.id,
    ]);
    if (item.weigh === 0) await deps.database.execute("UPDATE sites SET weigh = ? WHERE id = ? AND user_id = ?", [id, id, user.id]);
  } finally { account?.fill(0); }
}

function prepareNote(item: Extract<SyncIngest, { module: "notes" }>["item"]): NotePlain {
  if (item.body.includes("\0")) throw new AppError("笔记正文不能包含空字符");
  return {
    body: item.body, title: item.title ?? "", weigh: item.weigh ?? 0, pinned: item.pinned, archived: item.archived,
    attachments: item.attachments.map((file) => {
      if (file.name.includes("/") || file.name.includes("\\") || file.name.includes("\0")) throw new AppError("附件名称无效");
      const bytes = decodeBase64(file.data);
      if (bytes.byteLength > SYNC_ATTACHMENT_MAX_BYTES) throw new AppError(`附件「${file.name}」超过 20MB，无法同步`, 413, "SYNC_TOO_LARGE");
      return { name: file.name, type: file.type, bytes };
    }),
  };
}

async function writeNote(deps: SyncDeps, user: Receiver, item: NotePlain, existingId?: number) {
  if (effectiveNotesAccess(user.id, user.notesAccess === "enabled" ? "enabled" : "disabled") !== "enabled") {
    throw new AppError("接收账号未开通随手记，无法保存笔记", 403, "NOTES_ACCESS_DENIED");
  }
  const newBody = new TextEncoder().encode(item.body).byteLength;
  const newFiles = item.attachments.reduce((total, file) => total + file.bytes.byteLength, 0);
  let oldBody = 0;
  let oldFiles = 0;
  let previous: { id: number; key: string }[] = [];
  if (existingId !== undefined) {
    const current = await deps.database.first<Record<string, unknown>>("SELECT body, archived_at FROM notes WHERE id = ? AND user_id = ?", [existingId, user.id]);
    if (!current) throw new AppError("笔记不存在", 404);
    oldBody = new TextEncoder().encode(String(current.body ?? "")).byteLength;
    const files = await deps.database.query<Record<string, unknown>>("SELECT id, size, data, storage_key FROM attachments WHERE note_id = ? AND user_id = ? AND scope = 'note'", [existingId, user.id]);
    previous = files.map((file) => ({ id: Number(file.id), key: attachmentStorageKey({ data: String(file.data), storageKey: file.storage_key == null ? null : String(file.storage_key) }) }));
    oldFiles = files.reduce((total, file) => total + Number(file.size ?? 0), 0);
  }
  await refreshUsage(deps.database, user);
  assertRoom(user, newBody + newFiles - oldBody - oldFiles);
  const stored: { name: string; type: string; bytes: Uint8Array; storageKey: string }[] = [];
  let committed = false;
  try {
    for (const file of item.attachments) {
      const storageKey = newStorageKey();
      await deps.storage.put({ key: storageKey, body: file.bytes, contentType: file.type, size: file.bytes.byteLength });
      stored.push({ ...file, storageKey });
    }
    const now = Date.now();
    const pinned = item.archived ? 0 : item.pinned ? 1 : 0;
    let id = existingId;
    if (id === undefined) {
      id = insertedId(await deps.database.execute(
        "INSERT INTO notes (user_id, body, title, weigh, created_at, updated_at, pinned, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [user.id, item.body, item.title, item.weigh, now, now, pinned, item.archived ? now : null],
      ));
    } else {
      const current = await deps.database.first<Record<string, unknown>>("SELECT archived_at FROM notes WHERE id = ? AND user_id = ?", [id, user.id]);
      const archivedAt = item.archived ? (current?.archived_at == null ? now : Number(current.archived_at)) : null;
      await deps.database.execute("UPDATE notes SET body = ?, title = ?, updated_at = ?, pinned = ?, archived_at = ? WHERE id = ? AND user_id = ?", [item.body, item.title, now, pinned, archivedAt, id, user.id]);
    }
    for (const [position, file] of stored.entries()) {
      await deps.database.execute(
        "INSERT INTO attachments (user_id, scope, name, type, size, position, data, storage_key, note_id) VALUES (?, 'note', ?, ?, ?, ?, ?, ?, ?)",
        [user.id, file.name, file.type, file.bytes.byteLength, position, file.storageKey, file.storageKey, id],
      );
    }
    if (previous.length) {
      await deps.database.execute(`DELETE FROM attachments WHERE user_id = ? AND note_id = ? AND id IN (${previous.map(() => "?").join(", ")})`, [user.id, id, ...previous.map((file) => file.id)]);
    }
    committed = true;
    return id;
  } catch (error) {
    for (const file of stored) await deps.storage.delete(file.storageKey).catch(() => undefined);
    throw error;
  } finally {
    if (committed) for (const file of previous) await deps.storage.delete(file.key).catch(() => undefined);
  }
}

export async function syncKeyStatus(deps: SyncDeps) {
  const stored = await readSyncKey(deps.database);
  if (!stored) return { configured: false as const, userId: typeof syncAdminUserId };
  return { configured: true as const, userId: syncAdminUserId, prefix: stored.keyPrefix, createdAt: stored.createdAt, rotatedAt: stored.rotatedAt, lastUsedAt: stored.lastUsedAt };
}

export async function issueSyncKey(deps: SyncDeps, action: "generate" | "rotate") {
  const existing = await readSyncKey(deps.database);
  if (action === "generate" && existing) throw new AppError("已经有同步密钥，请轮换而不是再次生成", 409, "SYNC_KEY_EXISTS");
  if (action === "rotate" && !existing) throw new AppError("还没有同步密钥，请先生成", 404, "SYNC_KEY_MISSING");
  const admin = await adminAccount(deps);
  let account: Uint8Array;
  try {
    account = await deps.accountKey(admin);
  } catch { throw new AppError("当前账号还不能保存加密内容", 409, "SYNC_KEY_UNAVAILABLE"); }
  try {
    const pair = await createCredentialKeyPair(account);
    const secret = createToken();
    const now = Date.now();
    const prefix = secret.slice(0, 16);
    await writeSyncKey(deps.database, {
      keyHash: await hashToken(secret), keyPrefix: prefix, createdAt: existing?.createdAt ?? now, rotatedAt: existing ? now : null, lastUsedAt: null, ...pair,
    });
    return { secret, prefix, createdAt: existing?.createdAt ?? now, rotatedAt: existing ? now : null };
  } finally { account.fill(0); }
}

export async function revokeSyncKey(deps: SyncDeps) {
  const result = await deps.database.execute("DELETE FROM settings WHERE key = ?", [syncKeyName]);
  if (!result.changes) throw new AppError("还没有同步密钥", 404, "SYNC_KEY_MISSING");
  return { configured: false as const, userId: syncAdminUserId };
}

export async function catalog(deps: SyncDeps, userId: number, key: Uint8Array = new Uint8Array(), targetUrl?: string | null, targetUserId?: number | null): Promise<SyncCatalog> {
  return catalogOwners(deps, userId, userId, key, targetUrl, targetUserId);
}

export async function catalogOwners(deps: SyncDeps, viewerUserId: number, ownerUserId: number | "first", key: Uint8Array = new Uint8Array(), targetUrl?: string | null, targetUserId?: number | null): Promise<SyncCatalog> {
  const allRows = await deps.database.query<Record<string, unknown>>("SELECT id, username FROM users ORDER BY id ASC LIMIT 500");
  const allUsers: SyncOwner[] = allRows.map((row) => ({ id: Number(row.id), username: String(row.username) }));
  const ownerRows = ownerUserId === "first" ? allRows.slice(0, 1) : ownerUserId > 0
    ? await deps.database.query<Record<string, unknown>>("SELECT id, username FROM users WHERE id = ? LIMIT 1", [ownerUserId])
    : allRows;
  const owners: SyncOwner[] = ownerRows.map((row) => ({ id: Number(row.id), username: String(row.username) }));
  const ownerIds = owners.map((owner) => owner.id);
  if (ownerIds.length === 0) return { users: allUsers, categories: [], sites: [], certificates: [], notes: [] };

  const placeholders = ownerIds.map(() => "?").join(",");
  const categories = await deps.database.query<Record<string, unknown>>(
    `SELECT id, user_id, name, parent_id, icon, weigh FROM categories WHERE user_id IN (${placeholders}) ORDER BY user_id ASC, weigh DESC, id ASC LIMIT 2000`,
    ownerIds,
  );
  const sites = await deps.database.query<Record<string, unknown>>(
    `SELECT id, user_id, name, description, category_id, links, tags, pinned, is_public, archived_at, weigh, totp_secret, totp_ref,
      login_username, login_encrypted, login_ref, (IFNULL(login_username, '') <> '' OR IFNULL(has_login_password, 0) = 1) AS has_credential, has_totp
      FROM sites WHERE user_id IN (${placeholders}) ORDER BY user_id ASC, weigh DESC, id ASC LIMIT 2000`,
    ownerIds,
  );
  const certificates = await deps.database.query<Record<string, unknown>>(
    `SELECT id, user_id, name, url, notify_email FROM certificates WHERE user_id IN (${placeholders}) ORDER BY user_id ASC, updated_at DESC, id DESC LIMIT 2000`,
    ownerIds,
  );
  const notes = await deps.database.query<Record<string, unknown>>(`SELECT n.id, n.user_id, n.body, substr(n.body, 1, 80) AS preview, n.pinned, n.archived_at,
    CASE WHEN n.access_password IS NOT NULL AND n.access_password <> '' THEN 1 ELSE 0 END AS locked,
    (SELECT COUNT(*) FROM attachments a WHERE a.note_id = n.id AND a.user_id = n.user_id AND a.scope = 'note') AS attachment_count
    FROM notes n WHERE n.user_id IN (${placeholders}) ORDER BY n.user_id ASC, n.updated_at DESC, n.id DESC LIMIT 2000`, ownerIds);
  const byOwner = new Map<number, Uint8Array>();
  const accountFor = async (row: Record<string, unknown>): Promise<Uint8Array> => {
    const id = Number(row.user_id);
    let stored = byOwner.get(id);
    if (!stored) {
      stored = await deps.accountKey({ authRef: String(row.auth_ref ?? ""), salt: String(row.salt ?? ""), verifier: String(row.verifier ?? ""), passwordResetKey: String(row.password_reset_key ?? "") });
      byOwner.set(id, stored);
    }
    return stored;
  };
  const loadOwners = async () => {
    const rows = await deps.database.query<Record<string, unknown>>(`SELECT id, auth_ref, salt, verifier, password_reset_key FROM users WHERE id IN (${placeholders})`, ownerIds);
    for (const row of rows) { try { await accountFor(row); } catch { /* keys unavailable for records owned by this user */ } }
  };
  await loadOwners().catch(() => { /* key loading is best-effort; crypto failures below degrade gracefully */ });

  const result: SyncCatalog = {
    users: allUsers,
    categories: categories.map((row) => ({ id: Number(row.id), userId: Number(row.user_id), ownerUsername: "", name: String(row.name), parentId: row.parent_id == null ? null : Number(row.parent_id), icon: String(row.icon) })),
    sites: sites.map((row) => ({
      id: Number(row.id), userId: Number(row.user_id), ownerUsername: "", name: String(row.name), categoryId: row.category_id == null ? null : Number(row.category_id),
      hasCredential: asFlag(row.has_credential), hasTotp: asFlag(row.has_totp), archived: row.archived_at != null,
    })),
    certificates: certificates.map((row) => ({ id: Number(row.id), userId: Number(row.user_id), ownerUsername: "", name: String(row.name), url: String(row.url) })),
    notes: notes.map((row) => ({
      id: Number(row.id), userId: Number(row.user_id), ownerUsername: "", preview: String(row.preview ?? ""), pinned: asFlag(row.pinned), archived: row.archived_at != null,
      locked: asFlag(row.locked), attachmentCount: Number(row.attachment_count ?? 0),
    })),
  };
  const usernameById = new Map(owners.map((owner) => [owner.id, owner.username]));
  for (const category of result.categories) category.ownerUsername = usernameById.get(category.userId) ?? "";
  for (const site of result.sites) site.ownerUsername = usernameById.get(site.userId) ?? "";
  for (const certificate of result.certificates) certificate.ownerUsername = usernameById.get(certificate.userId) ?? "";
  for (const note of result.notes) note.ownerUsername = usernameById.get(note.userId) ?? "";

  if (!targetUrl) return result;
  const peer = assertSyncTarget(targetUrl).origin;
  const savedRows = await deps.database.query<Record<string, unknown>>(
    `SELECT user_id, target_user_id, module, local_id, peer_id, content_hash FROM sync_links WHERE user_id IN (${placeholders}) AND target_user_id = ? AND peer = ? AND direction = 'out'`,
    [...ownerIds, targetUserId ?? 0, peer],
  );
  const saved = new Map(savedRows.map((row) => [
    `${Number(row.user_id)}:${Number(row.target_user_id)}:${row.module}:${Number(row.local_id)}`,
    { peerId: Number(row.peer_id), hash: String(row.content_hash) },
  ]));
  const remoteId = (ownerId: number, module: SyncModule, id: number | null) => id == null ? null : saved.get(`${ownerId}:${targetUserId ?? 0}:${module}:${id}`)?.peerId ?? null;
  const mark = (ownerId: number, module: SyncModule, id: number, hash: string): SyncState => {
    const link = saved.get(`${ownerId}:${targetUserId ?? 0}:${module}:${id}`);
    return !link ? "new" : link.hash === hash ? "synced" : "changed";
  };

  const keyForRow = async (row: Record<string, unknown>): Promise<Uint8Array | null> => {
    const ownerId = Number(row.user_id);
    if (ownerId === viewerUserId) return key;
    try { return await accountFor(row); }
    catch { return null; }
  };

  for (const [index, row] of categories.entries()) {
    const ownerId = Number(row.user_id);
    const remoteParentId = row.parent_id == null ? null : Number(row.parent_id);
    const hash = await syncContentHash(["categories", String(row.name), String(row.icon), Number(row.weigh), remoteId(ownerId, "categories", remoteParentId)]);
    result.categories[index].syncState = mark(ownerId, "categories", Number(row.id), hash);
  }
  for (const [index, row] of sites.entries()) {
    const ownerId = Number(row.user_id);
    let totpSecret: string | null = null;
    if (row.totp_secret) {
      const rowKey = await keyForRow(row);
      if (rowKey) {
        try { totpSecret = await decryptWeb(String(row.totp_secret), rowKey, siteTotpContext(String(row.totp_ref ?? ""))); }
        catch { totpSecret = ""; }
      }
    }
    let links: unknown = []; let tags: unknown = [];
    try { links = JSON.parse(String(row.links)); tags = JSON.parse(String(row.tags ?? "[]")); } catch { /* invalid rows show as changed when a link exists */ }
    const hash = await syncContentHash(["sites", String(row.name), String(row.description ?? ""), links, tags, asFlag(row.pinned), asFlag(row.is_public), row.archived_at != null, Number(row.weigh), remoteId(ownerId, "categories", row.category_id == null ? null : Number(row.category_id)), totpSecret]);
    result.sites[index].syncState = mark(ownerId, "sites", Number(row.id), hash);
  }
  for (const [index, row] of certificates.entries()) {
    const ownerId = Number(row.user_id);
    const hash = await syncContentHash(["certificates", String(row.name), String(row.url), String(row.notify_email ?? "")]);
    result.certificates[index].syncState = mark(ownerId, "certificates", Number(row.id), hash);
  }
  for (const [index, row] of notes.entries()) {
    const ownerId = Number(row.user_id);
    const files = await deps.database.query<Record<string, unknown>>("SELECT name, type, size, data, storage_key FROM attachments WHERE note_id = ? AND user_id = ? AND scope = 'note' ORDER BY position, id", [row.id, ownerId]);
    const fingerprints: [string, string, string][] = [];
    let readable = true;
    for (const file of files) {
      try {
        const bytes = await readObject(deps.storage, attachmentStorageKey({ data: String(file.data), storageKey: file.storage_key == null ? null : String(file.storage_key) }), Number(file.size));
        fingerprints.push([String(file.name), String(file.type || "application/octet-stream"), await sha256Bytes(bytes)]);
      } catch { readable = false; break; }
    }
    result.notes[index].syncState = readable
      ? mark(ownerId, "notes", Number(row.id), await syncContentHash(["notes", String(row.body ?? ""), asFlag(row.pinned), row.archived_at != null, fingerprints]))
      : saved.has(`${ownerId}:${targetUserId ?? 0}:notes:${Number(row.id)}`) ? "changed" : "new";
  }
  return result;
}

const systemVersionPattern = /^[0-9A-Za-z][0-9A-Za-z._-]{0,31}$/;

export function assertIncomingSystemVersion(header: string | null) {
  const presented = header?.trim() ?? "";
  if (!presented) throw new AppError("对方没有提供系统版本，无法同步", 409, "SYNC_VERSION_MISMATCH");
  if (!systemVersionPattern.test(presented)) throw new AppError("对方系统版本无效，无法同步", 409, "SYNC_VERSION_MISMATCH");
  if (presented !== SYSTEM_VERSION) throw new AppError(`系统版本不一致（对方 ${presented}，本机 ${SYSTEM_VERSION}），无法同步`, 409, "SYNC_VERSION_MISMATCH");
}

export async function handshake(deps: SyncDeps, authorization: string | null, systemVersion: string | null) {
  assertIncomingSystemVersion(systemVersion);
  const { stored } = await receiverFor(deps, authorization);
  const admin = await adminAccount(deps);
  return { format: SYNC_FORMAT, version: SYNC_VERSION, systemVersion: SYSTEM_VERSION, spaceName: admin.spaceName, credentialPublicKey: stored.credentialPublicKey };
}

export async function targetUsers(deps: SyncDeps, authorization: string | null, systemVersion: string | null): Promise<SyncUserList> {
  assertIncomingSystemVersion(systemVersion);
  await receiverFor(deps, authorization);
  const rows = await deps.database.query<Record<string, unknown>>("SELECT id, username, space_name FROM users WHERE status = 1 ORDER BY id ASC LIMIT 500");
  const users: SyncTargetUser[] = rows.map((row) => ({ id: Number(row.id), username: String(row.username), spaceName: String(row.space_name ?? "") }));
  return { users };
}

async function unsealSite(deps: SyncDeps, sourceId: number, item: Extract<SyncIngest, { module: "sites" }>["item"]): Promise<SitePlain> {
  const plain: SitePlain = { ...item, links: [...item.links], tags: [...item.tags], totpSecret: null };
  if (!item.totpSecret) return plain;
  const stored = await readSyncKey(deps.database);
  if (!stored) throw new AppError("同步密钥无效", 401, "SYNC_UNAUTHORIZED");
  const account = await openAccount(deps, await adminAccount(deps));
  try {
    const privateKey = await openCredentialPrivateKey(stored.credentialPrivateKey, account);
    plain.totpSecret = item.totpSecret ? await openSyncSecret(item.totpSecret, privateKey, "totp", sourceId) : null;
    return plain;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("账号密文无法解开", 409);
  } finally { account.fill(0); }
}

const ownedTable = { categories: "categories", sites: "sites", certificates: "certificates", notes: "notes" } as const;

async function ownedRow(database: DatabaseAdapter, module: SyncModule, id: number, userId: number) {
  return database.first(`SELECT id FROM ${ownedTable[module]} WHERE id = ? AND user_id = ?`, [id, userId]);
}

async function readOutLink(database: DatabaseAdapter, userId: number, targetUserId: number, peer: string, module: SyncModule, localId: number) {
  return database.first<Record<string, unknown>>("SELECT peer_id, content_hash FROM sync_links WHERE user_id = ? AND target_user_id = ? AND peer = ? AND direction = 'out' AND module = ? AND local_id = ?", [userId, targetUserId, peer, module, localId]);
}

async function writeLink(database: DatabaseAdapter, userId: number, targetUserId: number, peer: string, direction: "out" | "in", module: SyncModule, localId: number, peerId: number, contentHash: string) {
  await database.execute(`INSERT INTO sync_links (user_id, target_user_id, peer, direction, module, local_id, peer_id, content_hash, synced_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, target_user_id, peer, direction, module, local_id)
    DO UPDATE SET peer_id = excluded.peer_id, content_hash = excluded.content_hash, synced_at = excluded.synced_at`,
    [userId, targetUserId, peer, direction, module, localId, peerId, contentHash, Date.now()]);
}

export async function present(deps: SyncDeps, authorization: string | null, query: URLSearchParams, systemVersion: string | null) {
  assertIncomingSystemVersion(systemVersion);
  const input = syncPresenceSchema.parse({
    sourceOrigin: query.get("sourceOrigin") ?? "",
    module: query.get("module") ?? "",
    sourceId: query.get("sourceId") ?? "",
    targetUserId: query.get("targetUserId") ?? "",
  });
  const receiver = await receiverFor(deps, authorization, input.targetUserId);
  if (!receiver.user) throw new AppError("目标用户不存在", 404, "SYNC_TARGET_USER_MISSING");
  const user = receiver.user;
  const peer = assertSyncTarget(input.sourceOrigin).origin;
  const link = await deps.database.first<Record<string, unknown>>("SELECT local_id FROM sync_links WHERE user_id = ? AND target_user_id = ? AND peer = ? AND direction = 'in' AND module = ? AND peer_id = ?", [user.id, user.id, peer, input.module, input.sourceId]);
  const localId = link ? Number(link.local_id) : 0;
  const exists = link ? await ownedRow(deps.database, input.module, localId, user.id) : null;
  return exists ? { present: true as const, id: localId } : { present: false as const };
}

export async function ingest(deps: SyncDeps, authorization: string | null, payload: unknown, systemVersion: string | null) {
  assertIncomingSystemVersion(systemVersion);
  const body = syncIngestSchema.parse(payload);
  const receiver = await receiverFor(deps, authorization, body.targetUserId);
  if (!receiver.user) throw new AppError("目标用户不存在", 404, "SYNC_TARGET_USER_MISSING");
  const user = receiver.user;
  const peer = assertSyncTarget(body.sourceOrigin).origin;
  const site = body.module === "sites" ? await unsealSite(deps, body.sourceId, body.item) : null;
  const note = body.module === "notes" ? prepareNote(body.item) : null;
  const link = await deps.database.first<Record<string, unknown>>("SELECT local_id, content_hash FROM sync_links WHERE user_id = ? AND target_user_id = ? AND peer = ? AND direction = 'in' AND module = ? AND peer_id = ?", [user.id, user.id, peer, body.module, body.sourceId]);
  const localId = link ? Number(link.local_id) : 0;
  const exists = link ? await ownedRow(deps.database, body.module, localId, user.id) : null;
  if (link && exists && String(link.content_hash) === body.contentHash) return { id: localId, status: "unchanged" as const };
  if (link && !exists) await deps.database.execute("DELETE FROM sync_links WHERE user_id = ? AND target_user_id = ? AND peer = ? AND direction = 'in' AND module = ? AND peer_id = ?", [user.id, user.id, peer, body.module, body.sourceId]);
  const id = link && exists
    ? body.module === "categories" ? (await updateCategory(deps, user.id, localId, body.item), localId)
      : body.module === "sites" ? (await updateSite(deps, user, localId, site!), localId)
      : body.module === "certificates" ? (await updateCertificate(deps, user, localId, body.item), localId)
      : (await writeNote(deps, user, note!, localId), localId)
    : body.module === "categories" ? await insertCategory(deps, user.id, body.item)
      : body.module === "sites" ? await insertSite(deps, user, site!)
      : body.module === "certificates" ? await insertCertificate(deps, user, body.item)
      : await writeNote(deps, user, note!);
  await writeLink(deps.database, user.id, user.id, peer, "in", body.module, id, body.sourceId, body.contentHash);
  return { id, status: (link && exists ? "updated" : "created") as SyncStatus };
}

async function updateCertificate(deps: SyncDeps, user: Receiver, id: number, item: Extract<SyncIngest, { module: "certificates" }>["item"]) {
  if (user.certificateAccess !== "enabled") throw new AppError("接收账号未开通证书监测，无法保存证书", 403, "CERTIFICATE_ACCESS_DENIED");
  const current = await deps.database.first("SELECT id FROM certificates WHERE id = ? AND user_id = ?", [id, user.id]);
  if (!current) throw new AppError("证书不存在", 404);
  await deps.database.execute("UPDATE certificates SET name = ?, url = ?, notify_email = ?, updated_at = ? WHERE id = ? AND user_id = ?", [item.name, item.url, item.notifyEmail, Date.now(), id, user.id]);
}

async function remote(response: Response) {
  const data = await response.json().catch(() => null) as { error?: string; id?: number; present?: boolean; status?: SyncStatus; format?: string; version?: number; systemVersion?: string; spaceName?: string; credentialPublicKey?: string; users?: SyncTargetUser[] } | null;
  if (!response.ok) throw new AppError(typeof data?.error === "string" ? data.error : "对方站点拒绝了这次同步", response.status || 502);
  if (!data) throw new AppError("对方站点没有返回同步结果", 502);
  return data;
}

async function requestRemote(url: URL, token: string, method: "GET" | "POST", body?: unknown) {
  try {
    return await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", [SYNC_SYSTEM_VERSION_HEADER]: SYSTEM_VERSION, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(body === undefined ? 15_000 : 120_000),
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("无法连接对方站点", 502, "SYNC_UNREACHABLE");
  }
}

export async function connectTarget(_deps: SyncDeps, payload: unknown) {
  const input = syncConnectSchema.parse(payload);
  const data = await remote(await requestRemote(endpoint(input.targetUrl, "handshake"), input.token, "GET"));
  if (data.format !== SYNC_FORMAT || data.version !== SYNC_VERSION) throw new AppError("对方不是可接收同步的 mist 站点", 409, "SYNC_PROTOCOL");
  const users = await remote(await requestRemote(endpoint(input.targetUrl, "users"), input.token, "GET"));
  return { format: data.format, version: data.version, systemVersion: data.systemVersion ?? "", spaceName: data.spaceName ?? "", peer: assertSyncTarget(input.targetUrl).origin, users: Array.isArray(users.users) ? users.users : [] };
}

async function readObject(storage: ObjectStorage, key: string, size: number) {
  if (size > SYNC_ATTACHMENT_MAX_BYTES) throw new AppError(`附件超过 ${SYNC_ATTACHMENT_MAX_BYTES / (1024 * 1024)}MB，无法同步`, 413, "SYNC_TOO_LARGE");
  const object = await storage.get(key);
  if (!object) throw new AppError("附件文件不存在", 404);
  const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
  if (bytes.byteLength !== size) throw new AppError("附件不完整，无法同步", 409);
  return bytes;
}

async function remoteCopyId(peer: string, token: string, sourceOrigin: string, targetUserId: number, module: SyncModule, localId: number) {
  const url = endpoint(peer, "present");
  url.searchParams.set("sourceOrigin", sourceOrigin);
  url.searchParams.set("targetUserId", String(targetUserId));
  url.searchParams.set("module", module);
  url.searchParams.set("sourceId", String(localId));
  const data = await remote(await requestRemote(url, token, "GET"));
  if (data.present !== true) return null;
  const id = Number(data.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new AppError("对方站点没有返回同步结果", 502);
  return id;
}

async function deliver(deps: SyncDeps, userId: number, targetUserId: number, peer: string, token: string, sourceOrigin: string, module: SyncModule, localId: number, hash: string, item: unknown, seal?: (publicKey: string) => Promise<unknown>) {
  const existing = await readOutLink(deps.database, userId, targetUserId, peer, module, localId);
  if (existing && String(existing.content_hash) === hash) {
    const remoteId = await remoteCopyId(peer, token, sourceOrigin, targetUserId, module, localId);
    if (remoteId !== null) {
      if (remoteId !== Number(existing.peer_id)) await writeLink(deps.database, userId, targetUserId, peer, "out", module, localId, remoteId, hash);
      return { id: remoteId, status: "unchanged" as const };
    }
  }
  let payload = item;
  if (seal) {
    const hello = await remote(await requestRemote(endpoint(peer, "handshake"), token, "GET"));
    if (hello.format !== SYNC_FORMAT || hello.version !== SYNC_VERSION) throw new AppError("对方不是可接收同步的 mist 站点", 409, "SYNC_PROTOCOL");
    if (!hello.credentialPublicKey) throw new AppError("对方没有提供密码加密公钥", 409, "SYNC_KEY_UNAVAILABLE");
    payload = await seal(hello.credentialPublicKey);
  }
  const data = await remote(await requestRemote(endpoint(peer, "ingest"), token, "POST", { module, sourceOrigin, sourceId: localId, targetUserId, contentHash: hash, item: payload }));
  const id = Number(data.id);
  if (!Number.isSafeInteger(id) || id <= 0 || (data.status !== "created" && data.status !== "updated" && data.status !== "unchanged")) throw new AppError("对方站点没有返回同步结果", 502);
  await writeLink(deps.database, userId, targetUserId, peer, "out", module, localId, id, hash);
  return { id, status: data.status };
}

export async function pushItem(deps: SyncDeps, userId: number, key: Uint8Array, payload: unknown) {
  const input = syncPushSchema.parse(payload);
  const dataOwnerId = input.sourceUserId ?? userId;
  let ownerKey = key;
  if (dataOwnerId !== userId) {
    const actor = await deps.database.first<Record<string, unknown>>("SELECT role FROM users WHERE id = ?", [userId]);
    if (String(actor?.role ?? "") !== "admin") throw new AppError("只有管理员可以同步其他账号的数据", 403, "SYNC_NOT_ADMIN");
    const account = await deps.database.first<Record<string, unknown>>("SELECT auth_ref, salt, verifier, password_reset_key FROM users WHERE id = ?", [dataOwnerId]);
    if (!account) throw new AppError("要同步的账号不存在", 404, "SYNC_OWNER_MISSING");
    try {
      ownerKey = await deps.accountKey({ authRef: String(account.auth_ref ?? ""), salt: String(account.salt ?? ""), verifier: String(account.verifier ?? ""), passwordResetKey: String(account.password_reset_key ?? "") });
    } catch {
      throw new AppError("无法解密该账号的数据，缺少密码恢复密钥", 409, "SYNC_OWNER_KEY_UNAVAILABLE");
    }
  }
  const peer = assertSyncTarget(input.targetUrl).origin;
  const sourceOrigin = assertSyncTarget(input.sourceOrigin).origin;
  if (input.module === "categories") {
    const row = await deps.database.first<Record<string, unknown>>("SELECT name, icon, weigh, parent_id FROM categories WHERE id = ? AND user_id = ?", [input.id, dataOwnerId]);
    if (!row) throw new AppError("分类不存在", 404);
    const parentRemoteId = row.parent_id == null ? null : Number((await readOutLink(deps.database, dataOwnerId, input.targetUserId, peer, "categories", Number(row.parent_id)))?.peer_id ?? 0) || null;
    const item = { name: String(row.name), icon: String(row.icon), parentRemoteId, weigh: Number(row.weigh) };
    return deliver(deps, dataOwnerId, input.targetUserId, peer, input.token, sourceOrigin, "categories", input.id, await syncContentHash(["categories", item.name, item.icon, item.weigh, item.parentRemoteId]), item);
  }
  if (input.module === "sites") {
    const row = await deps.database.first<Record<string, unknown>>("SELECT * FROM sites WHERE id = ? AND user_id = ?", [input.id, dataOwnerId]);
    if (!row) throw new AppError("站点不存在", 404);
    let totpSecret: string | null = null;
    if (row.totp_secret) {
      try { totpSecret = await decryptWeb(String(row.totp_secret), ownerKey, siteTotpContext(String(row.totp_ref ?? ""))); }
      catch { throw new AppError("站点验证器无法读取，缺少该账号的密码恢复密钥", 409); }
    }
    let links: string[]; let tags: string[];
    try { links = JSON.parse(String(row.links)) as string[]; tags = JSON.parse(String(row.tags ?? "[]")) as string[]; }
    catch { throw new AppError("站点数据无效", 409); }
    const categoryRemoteId = row.category_id == null ? null : Number((await readOutLink(deps.database, dataOwnerId, input.targetUserId, peer, "categories", Number(row.category_id)))?.peer_id ?? 0) || null;
    const item = {
      name: String(row.name), description: String(row.description ?? ""), links, tags,
      pinned: asFlag(row.pinned), isPublic: asFlag(row.is_public), archived: row.archived_at != null, weigh: Number(row.weigh), categoryRemoteId, totpSecret,
    };
    const hash = await syncContentHash(["sites", item.name, item.description, item.links, item.tags, item.pinned, item.isPublic, item.archived, item.weigh, item.categoryRemoteId, totpSecret]);
    return deliver(deps, dataOwnerId, input.targetUserId, peer, input.token, sourceOrigin, "sites", input.id, hash, item, async (publicKey) => ({
      ...item,
      totpSecret: totpSecret ? await sealSyncSecret(totpSecret, publicKey, "totp", input.id) : null,
    }));
  }
  if (input.module === "certificates") {
    const row = await deps.database.first<Record<string, unknown>>("SELECT name, url, notify_email FROM certificates WHERE id = ? AND user_id = ?", [input.id, dataOwnerId]);
    if (!row) throw new AppError("证书不存在", 404);
    const item = { name: String(row.name), url: String(row.url), notifyEmail: String(row.notify_email ?? "") };
    return deliver(deps, dataOwnerId, input.targetUserId, peer, input.token, sourceOrigin, "certificates", input.id, await syncContentHash(["certificates", item.name, item.url, item.notifyEmail]), item);
  }
  const row = await deps.database.first<Record<string, unknown>>("SELECT body, title, weigh, pinned, archived_at FROM notes WHERE id = ? AND user_id = ?", [input.id, dataOwnerId]);
  if (!row) throw new AppError("笔记不存在", 404);
  const files = await deps.database.query<Record<string, unknown>>(
    "SELECT name, type, size, data, storage_key FROM attachments WHERE note_id = ? AND user_id = ? AND scope = 'note' ORDER BY position, id",
    [input.id, dataOwnerId],
  );
  if (files.length > PRIVATE_ATTACHMENT_COUNT) throw new AppError(`最多同步 ${PRIVATE_ATTACHMENT_COUNT} 个附件`, 413);
  const attachments: { name: string; type: string; data: string; fingerprint: string }[] = [];
  for (const file of files) {
    const bytes = await readObject(deps.storage, attachmentStorageKey({ data: String(file.data), storageKey: file.storage_key == null ? null : String(file.storage_key) }), Number(file.size));
    const type = String(file.type || "application/octet-stream");
    attachments.push({ name: String(file.name), type, data: encodeBase64(bytes), fingerprint: await sha256Bytes(bytes) });
  }
  const item = { body: String(row.body ?? ""), title: String(row.title ?? ""), weigh: Number(row.weigh ?? 0), pinned: asFlag(row.pinned), archived: row.archived_at != null, attachments: attachments.map(({ name, type, data }) => ({ name, type, data })) };
  const hash = await syncContentHash(["notes", item.body, item.title, item.weigh, item.pinned, item.archived, attachments.map((file) => [file.name, file.type, file.fingerprint])]);
  return deliver(deps, dataOwnerId, input.targetUserId, peer, input.token, sourceOrigin, "notes", input.id, hash, item);
}
