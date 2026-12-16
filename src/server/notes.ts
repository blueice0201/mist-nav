import { and, asc, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { attachments, notes, users } from "./schema";
import { AppError, assertActiveSession, type Session } from "./auth";
import { accessHintInput, assertNoteReadable, makeNotePassword, noteAccessHint, noteAccessValue, notePasswordRequirement, passwordMode, readableNotes } from "./note-access";
import { db } from "./db";
import { getMemoAttachment } from "./memo-attachments";
import { assertStorageGrowth } from "./storage-quota";
import { getObjectStorage } from "./storage/provider";
import { attachmentStorageKey } from "./storage/attachment-key";
import { newStorageKey } from "./storage/keys";
import { NOTE_PASSWORD_MAX_LENGTH, NOTE_PREVIEW_LENGTH, NOTES_PAGE_SIZE, effectiveNotesAccess, noteBodyPresent, noteFileError, noteSingleMediaTitle, noteTitle, type Note, type NotesPage } from "../lib/notes";
import { PRIVATE_ATTACHMENT_COUNT } from "../lib/private-attachments";
import { STORAGE_MB_BYTES } from "../lib/storage-quota";

const positiveId = z.number().int().positive();
const instant = z.number().int().nonnegative().max(8640000000000000);
const manifestSchema = z.object({
  revision: instant.optional(),
  title: z.string().trim().max(120).nullable().optional(),
  accessPassword: z.string().max(NOTE_PASSWORD_MAX_LENGTH).nullable().optional(),
  accessHint: accessHintInput.optional(),
  items: z.array(z.union([
    z.object({ kind: z.literal("file"), key: z.string().regex(/^file-[0-9]$/) }).strict(),
    z.object({ kind: z.enum(["memo", "note"]), id: positiveId }).strict(),
  ])).max(PRIVATE_ATTACHMENT_COUNT),
}).strict();

export type StagedAttachment = { name: string; type: string; size: number; data: string };
export type StagedNote = { body: string; manifest: unknown; uploads: Map<string, StagedAttachment> };
const owner = (userId: number, id: number) => and(eq(notes.id, id), eq(notes.userId, userId));
const attachmentOwner = (userId: number, id: number) => and(eq(attachments.noteId, id), eq(attachments.userId, userId), eq(attachments.scope, "note"));
const attachmentMetadata = { id: attachments.id, name: attachments.name, type: attachments.type, size: attachments.size };

export function requireNotesAccess(userId: number) {
  const user = db().select({ access: users.notesAccess, status: users.status, quota: users.storageQuotaMb, used: users.storageUsedBytes })
    .from(users).where(eq(users.id, userId)).get();
  if (!user || user.status !== 1 || effectiveNotesAccess(userId, user.access) !== "enabled") throw new AppError("当前账号未获得随手记授权", 403, "NOTES_ACCESS_DENIED");
  return user;
}

export const noteFields = { id: notes.id, body: notes.body, title: notes.title, weigh: notes.weigh, createdAt: notes.createdAt, updatedAt: notes.updatedAt, pinned: notes.pinned, archivedAt: notes.archivedAt, passwordMode, accessHint: noteAccessHint };

function requireReadableNote(userId: number, id: number, session?: Session) {
  const note = db().select({ requirement: notePasswordRequirement }).from(notes).where(owner(userId, id)).get();
  if (!note) throw new AppError("笔记不存在", 404);
  assertNoteReadable(userId, id, note.requirement, session);
}

const noteExcerpt = sql<string>`substr(${notes.body}, 1, ${NOTE_PREVIEW_LENGTH})`;
const noteHasMore = sql<number>`length(${notes.body}) > ${NOTE_PREVIEW_LENGTH}`;

export function getNote(userId: number, id: number, session?: Session): Note;
export function getNote(userId: number, id: number, session: Session, preview: true): NotesPage["items"][number];
export function getNote(userId: number, id: number, session?: Session, preview = false) {
  const grant = session?.userId === userId ? session.unlockedNotes?.get(id) : undefined;
  const visible = sql`(${notes.accessPassword} IS NULL OR ${notePasswordRequirement} = ${grant ?? null})`;
  const body = preview ? noteExcerpt : notes.body;
  const result = db().select({ ...noteFields, requirement: notePasswordRequirement,
    body: sql<string>`CASE WHEN ${visible} THEN ${body} ELSE '' END`,
    truncated: preview ? sql<number>`CASE WHEN ${visible} THEN ${noteHasMore} ELSE 0 END` : sql<number>`0`,
  }).from(notes).where(owner(userId, id)).get();
  if (!result) throw new AppError("笔记不存在", 404);
  const { requirement, truncated, ...note } = result;
  assertNoteReadable(userId, id, requirement, session);
  const content = { ...note, locked: false, attachments: listNoteAttachments(userId, id) };
  return preview ? { ...content, truncated: !!truncated } : content;
}

function filters(userId: number, archived: boolean, visible: ReturnType<typeof readableNotes>, q?: string, from?: number, to?: number) {
  return [eq(notes.userId, userId), sql`(${notes.archivedAt} IS NOT NULL) = ${Number(archived)}`,
    q ? and(visible, sql`(instr(lower(${notes.body}), lower(${q})) > 0 OR instr(lower(${notes.title}), lower(${q})) > 0)`) : undefined,
    from === undefined ? undefined : gte(notes.updatedAt, from), to === undefined ? undefined : lt(notes.updatedAt, to)];
}
const textToHex = (text: string) => [...new TextEncoder().encode(text)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const hexToText = (hex: string) => new TextDecoder().decode(Uint8Array.from(hex.match(/.{2}/g) ?? [], (pair) => Number.parseInt(pair, 16)));

export function listNotes(userId: number, { archived = false, q, from, to, cursor, sort = "updated" }: { archived?: boolean; q?: string; from?: number; to?: number; cursor?: string; sort?: "updated" | "created" | "title" | "weigh" }, session?: Session): NotesPage {
  const visible = readableNotes(userId, session);
  const titleOrder = sort === "title";
  const weighOrder = sort === "weigh";
  let older;
  if (cursor) {
    if (titleOrder) {
      const parsed = /^t:([01]):([0-9a-f]{0,1200}):([0-9]{1,16})$/.exec(cursor);
      if (!parsed) throw new AppError("时间轴游标无效");
      const pinned = Number(parsed[1]); const text = hexToText(parsed[2]); const id = positiveId.parse(Number(parsed[3]));
      older = sql`${notes.pinned} < ${pinned} OR (${notes.pinned} = ${pinned} AND (lower(${notes.title}), ${notes.id}) > (${text}, ${id}))`;
    } else if (weighOrder) {
      const parsed = /^w:([01]):(-?[0-9]{1,16}):([0-9]{1,16})$/.exec(cursor);
      if (!parsed) throw new AppError("时间轴游标无效");
      const pinned = Number(parsed[1]); const weigh = Number(parsed[2]); const id = positiveId.parse(Number(parsed[3]));
      if (!Number.isSafeInteger(weigh)) throw new AppError("时间轴游标无效");
      older = sql`(${notes.pinned}, ${notes.weigh}, ${notes.id}) < (${pinned}, ${weigh}, ${id})`;
    } else {
      const parsed = /^s:([01]):([0-9]{1,16}):([0-9]{1,16})$/.exec(cursor);
      if (!parsed) throw new AppError("时间轴游标无效");
      const pinned = Number(parsed[1]);
      const time = instant.parse(Number(parsed[2])); const id = positiveId.parse(Number(parsed[3]));
      const column = sort === "created" ? notes.createdAt : notes.updatedAt;
      older = sql`(${notes.pinned}, ${column}, ${notes.id}) < (${pinned}, ${time}, ${id})`;
    }
  }
  let orderBy;
  // Time and title sorts ignore weigh, so a dragged order cannot outrank the selected sort.
  if (titleOrder) orderBy = [desc(notes.pinned), asc(sql`lower(${notes.title})`), asc(notes.id)];
  else if (weighOrder) orderBy = [desc(notes.pinned), desc(notes.weigh), desc(notes.id)];
  else if (sort === "created") orderBy = [desc(notes.pinned), desc(notes.createdAt), desc(notes.id)];
  else orderBy = [desc(notes.pinned), desc(notes.updatedAt), desc(notes.id)];
  const rows = db().select({ ...noteFields,
    locked: sql<number>`NOT (${visible})`,
    body: sql<string>`CASE WHEN ${visible} THEN ${noteExcerpt} ELSE '' END`,
    truncated: sql<number>`CASE WHEN ${visible} THEN ${noteHasMore} ELSE 0 END` })
    .from(notes).where(and(...filters(userId, archived, visible, q, from, to), older))
    .orderBy(...orderBy).limit(NOTES_PAGE_SIZE + 1).all();
  const hasMore = rows.length > NOTES_PAGE_SIZE;
  if (hasMore) rows.pop();
  const items = rows.map((row) => ({ ...row, locked: !!row.locked, truncated: !!row.truncated, attachments: [] as Note["attachments"] }));
  const visibleItems = items.filter((item) => !item.locked);
  if (visibleItems.length) {
    const byId = new Map(visibleItems.map((item) => [item.id, item]));
    const files = db().select({ ...attachmentMetadata, noteId: attachments.noteId }).from(attachments)
      .where(and(eq(attachments.userId, userId), eq(attachments.scope, "note"), inArray(attachments.noteId, [...byId.keys()])))
      .orderBy(asc(attachments.position), asc(attachments.id)).all();
    for (const { noteId, ...file } of files) if (noteId !== null) byId.get(noteId)?.attachments.push(file);
  }
  const last = rows.at(-1);
  let nextCursor: string | null = null;
  if (hasMore && last) {
    if (titleOrder) nextCursor = `t:${Number(last.pinned)}:${textToHex(String(last.title ?? "").toLowerCase())}:${last.id}`;
    else if (weighOrder) nextCursor = `w:${Number(last.pinned)}:${Number(last.weigh)}:${last.id}`;
    else nextCursor = `s:${Number(last.pinned)}:${sort === "created" ? last.createdAt : last.updatedAt}:${last.id}`;
  }
  return { items, nextCursor };
}

export function noteCalendar(userId: number, edges: number[], q?: string, archived = false, session?: Session) {
  const visible = readableNotes(userId, session);
  return edges.slice(0, -1).map((start, index) => !!db().select({ id: notes.id }).from(notes)
    .where(and(...filters(userId, archived, visible, q, start, edges[index + 1]))).limit(1).get());
}

export function organizeNote(userId: number, id: number, change: { pinned: boolean } | { archived: boolean } | { weigh: number }, session?: Session) {
  return db().transaction((tx) => {
    requireReadableNote(userId, id, session);
    const where = owner(userId, id);
    const current = tx.select({ pinned: notes.pinned, archivedAt: notes.archivedAt, weigh: notes.weigh }).from(notes).where(where).get();
    if (!current) throw new AppError("笔记不存在", 404);
    // Manual ordering only changes the weigh key, never the content revision or updatedAt.
    if ("weigh" in change) {
      const weigh = Math.floor(Number(change.weigh));
      return tx.update(notes).set({ weigh }).where(where).returning({ weigh: notes.weigh }).get()!;
    }
    if ("pinned" in change) {
      if (change.pinned && current.archivedAt !== null) throw new AppError("请先恢复笔记，再置顶", 409);
      if (change.pinned === current.pinned) return { pinned: current.pinned, archivedAt: current.archivedAt };
    } else if (change.archived === (current.archivedAt !== null)) return { pinned: current.pinned, archivedAt: current.archivedAt };
    // Organizing a note doesn't change its content revision or attachment usage.
    return tx.update(notes).set("pinned" in change ? { pinned: change.pinned }
      : change.archived ? { pinned: false, archivedAt: Date.now() } : { archivedAt: null })
      .where(where).returning({ pinned: notes.pinned, archivedAt: notes.archivedAt }).get()!;
  }, { behavior: "immediate" });
}

// Reorder a whole page in one request. Locked notes keep their current weigh
// because their rows reject writes until unlocked, matching the single-note API.
export function reorderNotes(userId: number, ids: number[], session?: Session) {
  return db().transaction(() => {
    requireNotesAccess(userId);
    const rows = db().select({ id: notes.id, requirement: notePasswordRequirement }).from(notes)
      .where(and(eq(notes.userId, userId), inArray(notes.id, ids))).all();
    const grants = session?.userId === userId ? session.unlockedNotes : undefined;
    const unlocked = new Set(rows.filter((row) => row.requirement === null || grants?.get(row.id) === row.requirement).map((row) => row.id));
    const base = ids.length;
    ids.forEach((id, index) => {
      if (!unlocked.has(id)) return;
      db().update(notes).set({ weigh: (base - index) * 10 }).where(owner(userId, id)).run();
    });
    return { ok: true };
  }, { behavior: "immediate" });
}

// Space available to the text part before reading it; the complete change is rechecked in the write transaction.
export function noteBodyBudget(userId: number, noteId?: number, session?: Session) {
  const { quota, used } = requireNotesAccess(userId);
  let freed = 0;
  if (noteId !== undefined) {
    requireReadableNote(userId, noteId, session);
    const previous = db().select({ bytes: sql<number>`length(CAST(${notes.body} AS BLOB))` }).from(notes).where(owner(userId, noteId)).get();
    if (!previous) throw new AppError("笔记不存在", 404);
    const files = db().select({ total: sql<number>`coalesce(sum(${attachments.size}), 0)` }).from(attachments).where(attachmentOwner(userId, noteId)).get();
    freed = previous.bytes + (files?.total ?? 0);
  }
  return Math.max(quota * STORAGE_MB_BYTES - used, 0) + freed;
}

async function deleteStoredObjects(storage: Awaited<ReturnType<typeof getObjectStorage>>, keys: string[]) {
  await Promise.all(keys.map(async (key) => {
    try { await storage.delete(key); }
    catch (error) { console.error("Failed to remove attachment object", error); }
  }));
}

export async function saveNote(session: Session, payload: StagedNote, noteId?: number) {
  const userId = session.userId;
  const { items, revision, title: manifestTitle, accessPassword, accessHint } = manifestSchema.parse(payload.manifest);
  if (!noteBodyPresent(payload.body) && items.length === 0) throw new AppError("写点内容，或添加一个附件再保存");
  if ((noteId !== undefined) !== (revision !== undefined)) throw new AppError("笔记版本无效");
  if (noteId !== undefined) requireReadableNote(userId, noteId, session);
  const newPassword = await makeNotePassword(accessPassword);
  assertActiveSession(session);
  const storage = await getObjectStorage();
  const copied: string[] = []; const removed: string[] = [];
  const memoCopies = new Map<number, string>();
  try {
    // Memo attachments are stored under the same provider key space. Copy them
    // before the SQL transaction so the transaction itself stays synchronous on
    // the local adapter while Worker storage remains fully asynchronous.
    for (const item of items) {
      if (item.kind !== "memo" || memoCopies.has(item.id)) continue;
      const source = getMemoAttachment(userId, item.id);
      const object = await storage.get(attachmentStorageKey(source));
      if (!object || object.size !== source.size) throw new AppError("备忘录附件不完整，请重新添加", 409);
      const target = newStorageKey();
      await storage.put({ key: target, body: object.body, contentType: source.type, size: source.size });
      copied.push(target);
      memoCopies.set(item.id, target);
    }

    const result = db().transaction(() => {
      requireNotesAccess(userId);
      const previous = noteId !== undefined ? db().select({ id: notes.id, body: notes.body, title: notes.title, updatedAt: notes.updatedAt,
        requirement: notePasswordRequirement, hint: noteAccessHint }).from(notes).where(owner(userId, noteId)).get() : undefined;
      if (noteId !== undefined && !previous) throw new AppError("笔记不存在", 404);
      if (previous) assertNoteReadable(userId, previous.id, previous.requirement, session);
      if (previous && previous.updatedAt !== revision) throw new AppError("笔记已在其他页面更新，请重新打开后再编辑", 409);
      const existing = noteId !== undefined ? db().select().from(attachments).where(attachmentOwner(userId, noteId)).all() : [];
      const visited = new Set<string>(); const keep = new Set<number>(); const consumed = new Set<string>();
      const final = items.map((item) => {
        const key = item.kind === "file" ? item.key : `${item.kind}-${item.id}`;
        if (visited.has(key)) throw new AppError("附件重复");
        visited.add(key);
        if (item.kind === "file") {
          const file = payload.uploads.get(item.key);
          if (!file) throw new AppError("附件内容无效");
          consumed.add(item.key);
          return { kind: item.kind, file } as const;
        }
        if (item.kind === "note") {
          const file = existing.find((entry) => entry.id === item.id);
          if (!file) throw new AppError("笔记附件不存在", 404);
          keep.add(file.id);
          return { kind: item.kind, file } as const;
        }
        const file = getMemoAttachment(userId, item.id);
        return { kind: item.kind, file } as const;
      });
      if (consumed.size !== payload.uploads.size) throw new AppError("附件内容无效");
      const error = noteFileError(final.map(({ file }) => file));
      if (error) throw new AppError(error, 413);
      const before = existing.reduce((sum, file) => sum + file.size, new TextEncoder().encode(previous?.body ?? "").byteLength);
      const after = final.reduce((sum, { file }) => sum + file.size, new TextEncoder().encode(payload.body).byteLength);
      assertStorageGrowth(userId, after - before);

      const updatedAt = Math.max(Date.now(), (previous?.updatedAt ?? 0) + 1);
      if (previous?.requirement && accessHint !== undefined) throw new AppError("请通过「重新上锁」修改锁定提示");
      const requirement = newPassword === undefined ? previous?.requirement ?? null : newPassword;
      if (!requirement && accessHint) throw new AppError("请先为笔记设置访问密码，再添加锁定提示");
      const hint = requirement ? (accessHint === undefined ? previous?.hint ?? null : accessHint || null) : null;
      const providedTitle = manifestTitle !== undefined && manifestTitle !== null ? String(manifestTitle).trim() : undefined;
      const singleMediaTitle = noteSingleMediaTitle(payload.body, final.map(({ file }) => file));
      let noteTitleValue: string;
      if (providedTitle) {
        noteTitleValue = providedTitle;
      } else if (previous) {
        noteTitleValue = providedTitle === "" ? (singleMediaTitle ?? "无标题笔记") : previous.title;
      } else {
        noteTitleValue = singleMediaTitle ?? (providedTitle === "" ? "无标题笔记" : noteTitle(payload.body));
      }
      const values = { body: payload.body, updatedAt, accessPassword: noteAccessValue(requirement, hint), title: noteTitleValue };
      const id = previous?.id ?? db().insert(notes).values({ ...values, userId, createdAt: updatedAt }).returning({ id: notes.id }).get().id;
      if (previous) db().update(notes).set(values).where(owner(userId, id)).run();
      for (const file of existing) if (!keep.has(file.id)) {
        db().delete(attachments).where(and(attachmentOwner(userId, id), eq(attachments.id, file.id))).run();
        removed.push(attachmentStorageKey(file));
      }
      final.forEach(({ kind, file }, position) => {
        if (kind === "note") {
          db().update(attachments).set({ position }).where(and(attachmentOwner(userId, id), eq(attachments.id, file.id))).run();
          return;
        }
        const data = kind === "memo" ? memoCopies.get(file.id) : attachmentStorageKey(file);
        if (!data) throw new AppError("备忘录附件不完整，请重新添加", 409);
        db().insert(attachments).values({ noteId: id, userId, scope: "note", name: file.name, type: file.type, size: file.size, data, storageKey: data, position }).run();
      });
      return { id, updatedAt, locked: typeof newPassword === "string", accessHint: hint };
    }, { behavior: "immediate" });
    if (newPassword !== undefined) session.unlockedNotes?.delete(result.id);
    await deleteStoredObjects(storage, removed);
    return result;
  } catch (error) {
    await deleteStoredObjects(storage, copied);
    throw error;
  }
}

function deleteNoteRows(userId: number, id: number, authorize: () => void) {
  return db().transaction(() => {
    authorize();
    const files = db().select({ data: attachments.data, storageKey: attachments.storageKey }).from(attachments).where(attachmentOwner(userId, id)).all();
    if (!db().delete(notes).where(owner(userId, id)).run().changes) throw new AppError("笔记不存在", 404);
    return files.map((file) => attachmentStorageKey(file));
  }, { behavior: "immediate" });
}

function deleteOwnedNoteRows(userId: number, id: number, session?: Session) {
  const removed = deleteNoteRows(userId, id, () => {
    requireNotesAccess(userId);
    requireReadableNote(userId, id, session);
  });
  session?.unlockedNotes?.delete(id);
  return removed;
}

export function deleteNote(userId: number, id: number, session?: Session) {
  const removed = deleteOwnedNoteRows(userId, id, session);
  void getObjectStorage().then((storage) => deleteStoredObjects(storage, removed));
  return { ok: true };
}

export async function deleteNoteAsync(userId: number, id: number, session?: Session) {
  const removed = deleteOwnedNoteRows(userId, id, session);
  await deleteStoredObjects(await getObjectStorage(), removed);
  return { ok: true };
}

export async function deleteManagedNote(userId: number, id: number, authorize: () => void) {
  const storage = await getObjectStorage();
  const removed = deleteNoteRows(userId, id, authorize);
  await deleteStoredObjects(storage, removed);
  return { ok: true };
}

export function getNoteAttachment(userId: number, noteId: number, id: number, session?: Session) {
  requireReadableNote(userId, noteId, session);
  return readNoteAttachment(userId, noteId, id);
}

// Storage lookups only. The owner and admin entry points authorize before calling them.
export function listNoteAttachments(userId: number, noteId: number) {
  return db().select(attachmentMetadata).from(attachments).where(attachmentOwner(userId, noteId))
    .orderBy(asc(attachments.position), asc(attachments.id)).all();
}

export function readNoteAttachment(userId: number, noteId: number, id: number) {
  const file = db().select().from(attachments).where(and(attachmentOwner(userId, noteId), eq(attachments.id, id))).get();
  if (!file) throw new AppError("附件不存在", 404);
  return file;
}


