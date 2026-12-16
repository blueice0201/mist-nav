import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import { attachments, memos } from "./schema";
import { AppError } from "./auth";
import { LEGACY_MEMO_ATTACHMENT_LIMIT, MEMO_ATTACHMENT_LIMIT, MEMO_TEXT_LIMIT, memoFileError, memoMimeType, type CloudMemo } from "../lib/memo";
import { removeAttachmentFiles } from "./attachment-storage";
import { getObjectStorage } from "./storage/provider";
import { attachmentStorageKey } from "./storage/attachment-key";
import { assertStorageGrowth } from "./storage-quota";
import { newStorageKey } from "./storage/keys";

const manifestInput = z.object({
  text: z.string().max(MEMO_TEXT_LIMIT), revision: z.number().int().nonnegative(),
  ids: z.array(z.union([z.number().int().positive().max(Number.MAX_SAFE_INTEGER), z.string().uuid()])).max(LEGACY_MEMO_ATTACHMENT_LIMIT),
}).strict();
const metadata = { id: attachments.id, name: attachments.name, type: attachments.type, size: attachments.size };
const memoOwner = (userId: number) => and(eq(attachments.userId, userId), eq(attachments.scope, "memo"));


async function deleteStoredObjects(storage: Awaited<ReturnType<typeof getObjectStorage>>, paths: string[]) {
  await Promise.all(paths.map(async (path) => {
    try { await storage.delete(path); }
    catch (error) { console.error("Failed to remove attachment object", error); }
  }));
}

export function getMemo(userId: number): CloudMemo {
  const row = db().select().from(memos).where(eq(memos.userId, userId)).get();
  return { text: row?.text ?? "", revision: row?.revision ?? 0, synced: row?.synced ?? false,
    attachments: db().select(metadata).from(attachments).where(memoOwner(userId)).orderBy(asc(attachments.position)).all() };
}
function checkRevision(userId: number, revision: number) {
  const row = db().select().from(memos).where(eq(memos.userId, userId)).get();
  if ((row?.revision ?? 0) !== revision) throw new AppError("云端备忘录已在其他页面更新，请复制当前文字后刷新页面", 409);
  return row;
}
export async function saveMemo(userId: number, form: FormData, assertActive: () => void = () => {}) {
  let value: unknown;
  try { value = JSON.parse(String(form.get("memo"))); } catch { throw new AppError("备忘录内容无效"); }
  const input = manifestInput.parse(value);
  if (new Set(input.ids).size !== input.ids.length) throw new AppError("附件重复");
  const uploads = new Map<string, { name: string; type: string; size: number; bytes: Buffer; data?: string }>();
  const files: File[] = [];
  for (const [id, file] of form) {
    if (id === "memo") continue;
    if (!input.ids.includes(id) || typeof file === "string" || uploads.has(id)) throw new AppError("附件内容无效");
    files.push(file);
    const error = memoFileError(files); if (error) throw new AppError(error, 413);
    if (!file.name || file.name.length > 255) throw new AppError("附件名称过长或为空");
    const data = Buffer.from(await file.arrayBuffer());
    uploads.set(id, { name: file.name, type: memoMimeType(file.type, file.name, data.subarray(0, 32)).slice(0, 128), size: file.size, bytes: data });
  }
  assertActive();
  const storage = await getObjectStorage();
  const written: string[] = []; const removed: string[] = [];
  try {
    for (const upload of uploads.values()) {
      const data = newStorageKey();
      await storage.put({ key: data, body: upload.bytes, contentType: upload.type, size: upload.size });
      upload.data = data;
      written.push(data);
    }
    const result = db().transaction(() => {
      const previous = checkRevision(userId, input.revision);
      const existing = db().select().from(attachments).where(memoOwner(userId)).all();
      const final = input.ids.map((id) => {
        const file = typeof id === "string" ? uploads.get(id) : existing.find((item) => item.id === id);
        if (!file) throw new AppError("附件不存在", 404);
        return { id, file };
      });
      const maxCount = uploads.size === 0 ? Math.max(existing.length, MEMO_ATTACHMENT_LIMIT) : MEMO_ATTACHMENT_LIMIT;
      const error = memoFileError(final.map((item) => item.file), maxCount); if (error) throw new AppError(error, 413);
      const previousBytes = existing.reduce((total, file) => total + file.size, Buffer.byteLength(previous?.synced ? previous.text : ""));
      const nextBytes = final.reduce((total, { file }) => total + file.size, Buffer.byteLength(input.text));
      assertStorageGrowth(userId, nextBytes - previousBytes);
      for (const file of existing) if (!input.ids.includes(file.id)) {
        db().delete(attachments).where(and(eq(attachments.id, file.id), memoOwner(userId))).run();
        removed.push(attachmentStorageKey(file));
      }
      const uploadedIds: Record<string, number> = {};
      for (const [position, { id }] of final.entries()) {
        if (typeof id === "string") {
          const { bytes: _bytes, data, ...upload } = uploads.get(id)!;
          void _bytes;
          if (!data) throw new AppError("附件上传失败", 500);
          const row = db().insert(attachments).values({ ...upload, userId, position, data, storageKey: data }).returning({ id: attachments.id }).get();
          uploadedIds[id] = row.id;
        } else db().update(attachments).set({ position }).where(and(eq(attachments.id, id), memoOwner(userId))).run();
      }
      db().insert(memos).values({ userId, text: input.text, synced: true, revision: input.revision + 1 })
        .onConflictDoUpdate({ target: memos.userId, set: { text: input.text, synced: true, revision: input.revision + 1 } }).run();
      return { ...getMemo(userId), uploadedIds };
    }, { behavior: "immediate" });
    await deleteStoredObjects(storage, removed);
    return result;
  } catch (error) {
    await deleteStoredObjects(storage, written);
    removeAttachmentFiles(written);
    throw error;
  }
}
function deleteMemoRows(userId: number, revision: number) {
  const removed: string[] = [];
  const result = db().transaction(() => {
    checkRevision(userId, revision);
    removed.push(...db().select({ data: attachments.data }).from(attachments).where(memoOwner(userId)).all().map((item) => attachmentStorageKey(item)));
    db().delete(attachments).where(memoOwner(userId)).run();
    db().insert(memos).values({ userId, text: "", synced: false, revision: revision + 1 })
      .onConflictDoUpdate({ target: memos.userId, set: { text: "", synced: false, revision: revision + 1 } }).run();
    return getMemo(userId);
  });
  return { result, removed };
}
export function deleteMemo(userId: number, revision: number) {
  const { result, removed } = deleteMemoRows(userId, revision);
  removeAttachmentFiles(removed);
  return result;
}
export async function deleteMemoAsync(userId: number, revision: number) {
  const { result, removed } = deleteMemoRows(userId, revision);
  await deleteStoredObjects(await getObjectStorage(), removed);
  return result;
}
export { getMemoAttachment } from "./memo-attachments";


