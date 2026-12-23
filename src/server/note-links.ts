import { AppError } from "./app-error";
import { noteSharePath, noteSingleMediaTitle, noteTitle, type NoteLinkSummary, type NoteLinkVisitorPage } from "../lib/notes";
import { getRuntimeDatabase } from "./runtime-database";
import { deriveKeysUniversal, randomBytesUniversal } from "./crypto-universal";
import type { DatabaseAdapter } from "./db/types";

export const NOTE_LINK_TOKEN_LENGTH = 6;
const SHARE_COOKIE_PREFIX = "mist_share_";

export type NoteLinkRecord = {
  id: number;
  token: string;
  noteId: number;
  userId: number;
  expiresAt: number | null;
  accessPassword: string | null;
  hasPassword: boolean;
  createdAt: number;
};

type ShareLinkRow = {
  id: number; token: string; expires_at: number | null; access_password: string | null; created_at: number;
  visit_count: number; visitor_count: number;
};

const summaryColumns = "id, token, expires_at, access_password, created_at, visit_count, visitor_count";

export type ShareView =
  | { state: "missing" }
  | { state: "expired" }
  | { state: "password" }
  | {
      state: "ok";
      linkId: number;
      hasPassword: boolean;
      note: {
        id: number;
        userId: number;
        title: string;
        body: string;
        attachments: Array<{ id: number; name: string; type: string; size: number }>;
      };
    };

function now() {
  return Date.now();
}

function randomToken(): string {
  let out = "";
  while (out.length < NOTE_LINK_TOKEN_LENGTH) {
    const bytes = randomBytesUniversal(NOTE_LINK_TOKEN_LENGTH * 2);
    for (const byte of bytes) {
      if (byte >= 250) continue;
      out += String(byte % 10);
      if (out.length >= NOTE_LINK_TOKEN_LENGTH) break;
    }
  }
  return out;
}

async function generateToken(db: DatabaseAdapter): Promise<string> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const token = randomToken();
    const existing = await db.first<{ id: number; expires_at: number | null }>("SELECT id, expires_at FROM note_links WHERE token = ?", [token]);
    if (!existing) return token;
    // 同 token 的旧链接已过期：释放旧记录并复用该 token
    const expiresAt = existing.expires_at == null ? null : Number(existing.expires_at);
    if (isExpired(expiresAt)) {
      await db.execute("DELETE FROM note_links WHERE token = ? AND expires_at IS NOT NULL AND expires_at <= ?", [token, now()]);
      const stillExists = await db.first<{ id: number }>("SELECT 1 AS id FROM note_links WHERE token = ?", [token]);
      if (!stillExists) return token;
    }
    // 未过期或回收失败：换下一个 token 继续重试
  }
  throw new AppError("生成分享链接失败，请重试", 500);
}

async function hashPassword(password: string): Promise<string> {
  const salt = Array.from(randomBytesUniversal(32), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const { verifier } = await deriveKeysUniversal(password, salt);
  return `custom:${salt}:${verifier}`;
}

function timingSafeEqualString(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) diff |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return diff === 0;
}

async function verifyPassword(stored: string | null, password: string): Promise<boolean> {
  if (!stored) return false;
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "custom") return false;
  const [, salt, verifier] = parts;
  if (!salt || !verifier) return false;
  const { verifier: derived } = await deriveKeysUniversal(password, salt);
  return timingSafeEqualString(derived, verifier);
}

async function assertNoteOwner(db: DatabaseAdapter, userId: number, noteId: number) {
  const row = await db.first<{ id: number }>("SELECT id AS id FROM notes WHERE id = ? AND user_id = ?", [noteId, userId]);
  if (!row) throw new AppError("笔记不存在", 404);
}

async function selectShareRow(db: DatabaseAdapter, token: string) {
  return db.first<{
    link_id: number; note_id: number; user_id: number; token: string; share_expires_at: number | null;
    access_password: string | null; note_id2: number; note_title: string; note_body: string;
  }>(
    `SELECT nl.id AS link_id, nl.note_id AS note_id, nl.user_id AS user_id, nl.token AS token,
            nl.expires_at AS share_expires_at, nl.access_password AS access_password,
            n.id AS note_id2, n.title AS note_title, n.body AS note_body
     FROM note_links nl JOIN notes n ON n.id = nl.note_id WHERE nl.token = ?`,
    [token]
  );
}

function isExpired(expiresAt: number | null): boolean {
  return expiresAt !== null && expiresAt <= now();
}

function linkSummary(row: ShareLinkRow): NoteLinkSummary {
  return {
    id: Number(row.id),
    token: String(row.token),
    url: noteSharePath(String(row.token)),
    expiresAt: row.expires_at == null ? null : Number(row.expires_at),
    hasPassword: row.access_password != null,
    createdAt: Number(row.created_at),
    visitCount: Number(row.visit_count),
    visitorCount: Number(row.visitor_count),
  };
}

export async function createNoteLink(userId: number, noteId: number, input: { expiresAt?: number | null; accessPassword?: string | null }) {
  const db = await getRuntimeDatabase();
  await assertNoteOwner(db, userId, noteId);
  const token = await generateToken(db);
  const expiresAt = input.expiresAt == null ? null : Number(input.expiresAt);
  const accessPassword = input.accessPassword ? await hashPassword(String(input.accessPassword)) : null;
  const createdAt = now();
  const result = await db.execute(
    `INSERT INTO note_links (note_id, user_id, token, expires_at, access_password, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [noteId, userId, token, expiresAt, accessPassword, createdAt]
  );
  return {
    id: Number(result.lastInsertRowid ?? 0),
    token,
    noteId,
    userId,
    expiresAt,
    accessPassword,
    hasPassword: !!accessPassword,
    createdAt,
    visitCount: 0,
    visitorCount: 0,
  };
}

export async function listNoteLinks(userId: number, noteId: number): Promise<NoteLinkSummary[]> {
  const db = await getRuntimeDatabase();
  await assertNoteOwner(db, userId, noteId);
  const rows = await db.query<ShareLinkRow>(
    `SELECT ${summaryColumns} FROM note_links WHERE note_id = ? AND user_id = ? ORDER BY created_at DESC, id DESC`,
    [noteId, userId]
  );
  return rows.map(linkSummary);
}

export async function deleteNoteLink(userId: number, noteId: number, linkId: number): Promise<{ ok: true }> {
  const db = await getRuntimeDatabase();
  // User deletion only: the signed-in user, this note, and this share must be the same owner.
  const match = await db.first<{ id: number }>(
    `SELECT nl.id AS id
     FROM note_links nl
     INNER JOIN notes n ON n.id = nl.note_id AND n.user_id = nl.user_id
     WHERE nl.id = ? AND nl.note_id = ? AND nl.user_id = ? AND n.id = ? AND n.user_id = ?`,
    [linkId, noteId, userId, noteId, userId]
  );
  if (!match) throw new AppError("分享链接不存在", 404);
  const result = await db.execute("DELETE FROM note_links WHERE id = ? AND note_id = ? AND user_id = ?", [linkId, noteId, userId]);
  if (!result.changes) throw new AppError("分享链接不存在", 404);
  return { ok: true };
}

// ---- Admin ----

export async function adminListNoteLinks(noteId: number): Promise<NoteLinkSummary[]> {
  const db = await getRuntimeDatabase();
  const exists = await db.first<{ id: number }>("SELECT id AS id FROM notes WHERE id = ?", [noteId]);
  if (!exists) throw new AppError("笔记不存在", 404);
  const rows = await db.query<ShareLinkRow>(
    `SELECT ${summaryColumns} FROM note_links WHERE note_id = ? ORDER BY created_at DESC, id DESC`,
    [noteId]
  );
  return rows.map(linkSummary);
}

export async function adminListNoteLinkVisitors(noteId: number, linkId: number, requestedPage: number): Promise<NoteLinkVisitorPage> {
  const db = await getRuntimeDatabase();
  const stats = await db.first<{ visit_count: number; visitor_count: number }>(
    "SELECT visit_count, visitor_count FROM note_links WHERE id = ? AND note_id = ?", [linkId, noteId]);
  if (!stats) throw new AppError("分享链接不存在", 404);
  const pageSize = 20;
  const total = Number(stats.visitor_count);
  const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)));
  const items = total === 0 ? [] : await db.query<NoteLinkVisitorPage["items"][number]>(
    `SELECT ip, visit_count AS visitCount, first_seen_at AS firstSeenAt, last_seen_at AS lastSeenAt
     FROM note_link_visitors WHERE link_id = ? ORDER BY last_seen_at DESC, ip LIMIT ? OFFSET ?`,
    [linkId, pageSize, (page - 1) * pageSize]);
  return { items, visitCount: Number(stats.visit_count), total, page, pageSize };
}

export async function adminDeleteNoteLink(noteId: number, linkId: number): Promise<{ ok: true }> {
  const db = await getRuntimeDatabase();
  const result = await db.execute("DELETE FROM note_links WHERE id = ? AND note_id = ?", [linkId, noteId]);
  if (!result.changes) throw new AppError("分享链接不存在", 404);
  return { ok: true };
}

export async function adminClearNoteLinkPassword(noteId: number, linkId: number): Promise<{ ok: true }> {
  const db = await getRuntimeDatabase();
  const result = await db.execute("UPDATE note_links SET access_password = NULL WHERE id = ? AND note_id = ?", [linkId, noteId]);
  if (!result.changes) throw new AppError("分享链接不存在", 404);
  return { ok: true };
}

// ---- Public view / verify ----

const shareFailures = new Map<string, { count: number; until: number }>();
const SHARE_FAILURE_WINDOW = 5 * 60 * 1000;

function recordShareFailure(token: string) {
  const nowMs = now();
  const prior = shareFailures.get(token);
  if (prior && prior.until > nowMs) shareFailures.set(token, { count: prior.count + 1, until: prior.until });
  else shareFailures.set(token, { count: 1, until: nowMs + SHARE_FAILURE_WINDOW });
}

function checkShareLimit(token: string) {
  const nowMs = now();
  const prior = shareFailures.get(token);
  if (prior && prior.until > nowMs && prior.count >= 10) throw new AppError("尝试次数过多，请稍后重试", 429);
}

async function resolveShareCore(db: DatabaseAdapter, token: string, cookieValue: string | null, password?: string): Promise<ShareView> {
  const row = await selectShareRow(db, token);
  if (!row) return { state: "missing" };
  if (isExpired(row.share_expires_at)) return { state: "expired" };
  const noteId = Number(row.note_id2 ?? row.note_id);
  const noteUserId = Number(row.user_id);
  const noteBody = String(row.note_body ?? "");
  if (row.access_password != null) {
    const ok = password !== undefined ? await verifyPassword(String(row.access_password), password) : cookieValue === String(row.access_password);
    if (!ok) return { state: "password" };
  }
  const attachments = await db.query<{
    id: number; name: string; type: string; size: number;
  }>(
    `SELECT id, name, type, size FROM attachments WHERE note_id = ? AND user_id = ? AND scope = 'note' ORDER BY position, id`,
    [noteId, noteUserId]
  );
  return {
    state: "ok",
    linkId: Number(row.link_id),
    hasPassword: row.access_password != null,
    note: {
      id: noteId,
      userId: noteUserId,
      title: row.note_title?.trim() || (noteSingleMediaTitle(noteBody, attachments) ?? noteTitle(noteBody)),
      body: noteBody,
      attachments: attachments.map((a) => ({ id: Number(a.id), name: String(a.name), type: String(a.type), size: Number(a.size) })),
    },
  };
}

export async function resolveShareView(token: string, cookieValue: string | null, password?: string): Promise<ShareView> {
  const db = await getRuntimeDatabase();
  return resolveShareCore(db, token, cookieValue, password);
}

export async function recordShareVisit(token: string, linkId: number, cookie: string | null, ip: string | null) {
  const db = await getRuntimeDatabase();
  const timestamp = now();
  const filter = "id = ? AND token = ? AND (expires_at IS NULL OR expires_at > ?) AND (access_password IS NULL OR access_password = ?)";
  const args = [linkId, token, timestamp, cookie];
  // One statement updates the distinct-IP row and its counters through the database triggers.
  const result = ip === null
    ? await db.execute(`UPDATE note_links SET visit_count = visit_count + 1 WHERE ${filter}`, args)
    : await db.execute(
      `INSERT INTO note_link_visitors (link_id, ip, first_seen_at, last_seen_at)
       SELECT id, ?, ?, ? FROM note_links WHERE ${filter}
       ON CONFLICT(link_id, ip) DO UPDATE SET visit_count = visit_count + 1,
         last_seen_at = max(last_seen_at, excluded.last_seen_at)`,
      [ip, timestamp, timestamp, ...args]);
  return result.changes > 0;
}

export async function verifyShareLink(token: string, password: string): Promise<{ accessPassword: string }> {
  const db = await getRuntimeDatabase();
  const row = await selectShareRow(db, token);
  if (!row) throw new AppError("链接不存在", 404);
  if (isExpired(row.share_expires_at)) throw new AppError("链接已过期", 410);
  if (!row.access_password) throw new AppError("该链接不需要访问密码", 409);
  checkShareLimit(token);
  const ok = await verifyPassword(String(row.access_password), password);
  if (!ok) {
    recordShareFailure(token);
    throw new AppError("访问密码不正确", 400, "SHARE_PASSWORD_INVALID");
  }
  return { accessPassword: String(row.access_password) };
}

export async function readShareAttachment(token: string, cookieValue: string | null, attachmentId: number) {
  const db = await getRuntimeDatabase();
  const row = await selectShareRow(db, token);
  if (!row) throw new AppError("链接不存在", 404);
  if (isExpired(row.share_expires_at)) throw new AppError("链接已过期", 410);
  if (row.access_password != null && cookieValue !== String(row.access_password)) throw new AppError("未验证访问密码", 403);
  const file = await db.first<{
    id: number; note_id: number; user_id: number; scope: string; name: string; type: string; size: number;
    data: string; storage_key: string | null;
  }>(
    `SELECT id, note_id, user_id, scope, name, type, size, data, storage_key FROM attachments WHERE id = ? AND note_id = ? AND user_id = ? AND scope = 'note'`,
    [attachmentId, Number(row.note_id2 ?? row.note_id), Number(row.user_id)]
  );
  if (!file) throw new AppError("附件不存在", 404);
  return {
    id: Number(file.id),
    data: String(file.data ?? file.storage_key ?? ""),
    storageKey: file.storage_key ?? null,
    name: String(file.name),
    type: String(file.type),
    size: Number(file.size),
  };
}

export function shareCookieName(token: string) {
  return `${SHARE_COOKIE_PREFIX}${token}`;
}
