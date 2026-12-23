import { sessionCookie } from "./session-cookie";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { NOTE_ACCESS_HINT_MAX_LENGTH, NOTE_PREVIEW_LENGTH, notePreviewTimeLabel, type Note, type NoteLinkSummary, type NoteLinkVisitorPage, type NotesPage, type NoteSaveResult } from "../src/lib/notes";
import type { AdminList, AdminNote, AdminNoteArchiveFilter, AdminNoteDetail, AdminNoteListOptions } from "../src/lib/admin";
import { PRIVATE_ATTACHMENT_COUNT, PRIVATE_ATTACHMENT_FILE_SIZE, privateAttachmentError } from "../src/lib/private-attachments";

const form = (body: string, items: unknown[] = [], files: [string, string, string][] = [], revision?: number, accessPassword?: string | null, accessHint?: string, title?: string) => {
  const data = new FormData();
  data.append("manifest", JSON.stringify({ items, revision, accessPassword, accessHint, title }));
  data.append("body", new Blob([body], { type: "text/plain" }), "note.txt");
  for (const [key, contents, name] of files) data.append(key, new Blob([contents], { type: "text/html" }), name);
  return data;
};
const json = (method: string, value: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });

test("memo and note use the same inclusive attachment limits", () => {
  const file = (size: number) => ({ name: "file", size });
  assert.equal(privateAttachmentError(Array.from({ length: PRIVATE_ATTACHMENT_COUNT }, () => file(1))), null);
  assert.match(privateAttachmentError(Array.from({ length: 11 }, () => file(1)))!, /10/);
  assert.equal(privateAttachmentError([file(PRIVATE_ATTACHMENT_FILE_SIZE), file(PRIVATE_ATTACHMENT_FILE_SIZE)]), null);
  assert.match(privateAttachmentError([file(PRIVATE_ATTACHMENT_FILE_SIZE + 1)])!, /50MB/);
  assert.match(privateAttachmentError([file(PRIVATE_ATTACHMENT_FILE_SIZE), file(PRIVATE_ATTACHMENT_FILE_SIZE), file(1)])!, /100MB/);
});

test("note preview adds a date only outside the current local day", () => {
  const today = new Date(2026, 10, 19, 0, 1);
  assert.equal(notePreviewTimeLabel(new Date(2026, 10, 19, 0, 0), today), "00:00");
  assert.equal(notePreviewTimeLabel(new Date(2026, 10, 18, 23, 59), today), "2026年11月18日 23:59");
  assert.equal(notePreviewTimeLabel(new Date(2025, 10, 19, 8, 5), today), "2025年11月19日 08:05");
});

test("notes API checks owner isolation, admin password management, timeline, shared quota, and memo copies", { timeout: 45000 }, async () => {
  const project = resolve(__dirname, "../..");
  const directory = mkdtempSync(join(tmpdir(), "mist-notes-api-"));
  const filename = join(directory, "vault.db"); const filesPath = join(directory, "files");
  const listener = createServer(); listener.listen(0, "127.0.0.1"); await once(listener, "listening");
  const port = (listener.address() as { port: number }).port; listener.close(); await once(listener, "close");
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["scripts/start.mjs"], { cwd: project, stdio: "pipe", env: {
    ...process.env, PORT: String(port), BIND_HOST: "127.0.0.1", DATABASE_PATH: filename, ATTACHMENTS_PATH: filesPath, COOKIE_SECURE: "false", NEXT_TELEMETRY_DISABLED: "1", TRUST_SHARE_PROXY: "true",
  } });
  let log = ""; child.stderr?.on("data", (data) => { log += String(data); });
  const request = (path: string, cookie = "", options: RequestInit = {}) => fetch(`${base}/api/${path}`, { ...options, headers: { Origin: base, Cookie: cookie, ...options.headers } });
  const account = (username: string) => ({ username, password: `${username}-password-123`, spaceName: username, spaceIcon: "mist" });
  async function login(path: string, user: string) {
    const res = await request(path, "", json("POST", account(user))); assert.equal(res.status, 200, await res.text());
    return sessionCookie(res);
  }
  const cookieId = async (cookie: string) => (await (await request("session", cookie)).json()).user.id as number;
  const quota = (id: number) => {
    const db = new Database(filename, { readonly: true });
    try { return Number(db.prepare("SELECT storage_used_bytes FROM users WHERE id = ?").pluck().get(id)); }
    finally { db.close(); }
  };
  const fileCount = () => readdirSync(filesPath, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).length;
  const read = async <T>(res: Response, status: number) => { const text = await res.text(); assert.equal(res.status, status, text); return JSON.parse(text) as T; };
  try {
    let online = false;
    for (let tick = 0; tick < 100; tick++) {
      try { online = (await request("session")).ok; if (online) break; } catch {}
      await new Promise((ready) => setTimeout(ready, 100));
    }
    assert.ok(online, log);
    assert.equal((await request("notes")).status, 401);
    assert.equal((await request("admin/notes")).status, 401);
    const admin = await login("auth/setup", "admin"); const adminId = await cookieId(admin);
    assert.equal(adminId, 1);
    assert.equal((await request("notes", admin)).status, 200);
  const adminNotes = async (query = "", page = 1, archive?: AdminNoteArchiveFilter, options?: Pick<AdminNoteListOptions, "sort" | "direction">) => {
      const params = new URLSearchParams({ q: query, page: String(page) });
      if (archive) params.set("archive", archive);
    if (options?.sort) params.set("sort", options.sort);
    if (options?.direction) params.set("direction", options.direction);
      return read<AdminList<AdminNote>>(await request(`admin/notes?${params}`, admin), 200);
    };
    assert.deepEqual(await adminNotes(), { items: [], total: 0, page: 1, pageSize: 10 });
    const grant = (target: number, access: "enabled" | "disabled", actor = admin) => request(`admin/users/${target}/notes-access`, actor, json("PUT", { notesAccess: access }));
    const denied = await read<{ error: string }>(await grant(adminId, "disabled"), 403);
    assert.match(denied.error, /不允许修改/);
    assert.equal((await grant(adminId, "enabled")).status, 403);
    const session = await read<{ user: { notesAccess: string } }>(await request("session", admin), 200);
    assert.equal(session.user.notesAccess, "enabled");
    const adminList = await read<{ items: { id: number; notesAccess: string }[] }>(await request("admin/users", admin), 200);
    assert.equal(adminList.items.find((row) => row.id === adminId)?.notesAccess, "enabled");
    assert.equal((await request("site-settings", admin, json("PUT", { title: "Notes", icon: "", registration: "", registrationOpen: true }))).status, 200);
    const other = await login("auth/register", "other"); const otherId = await cookieId(other);
    assert.equal((await request("notes", other)).status, 403);
    assert.equal((await request("admin/notes", other)).status, 403);
    assert.equal((await grant(otherId, "enabled", other)).status, 403);
    assert.equal((await grant(otherId, "enabled")).status, 200);

    const longBody = "# 时间轴长文\n" + "正文\n".repeat(50000);
    const first = await read<{ id: number; updatedAt: number }>(await request("notes", admin, { method: "POST", body: form(longBody, [{ kind: "file", key: "file-0" }], [["file-0", "<h1>unsafe</h1>", "附件.html"]]) }), 201);
    const detail = await read<Note>(await request(`notes/${first.id}`, admin), 200);
    assert.equal(detail.body, longBody); assert.equal(detail.attachments[0].name, "附件.html");
    assert.deepEqual((await adminNotes()).items, [{ id: first.id, title: detail.title, ownerUsername: "admin", bodyPreview: `${longBody.slice(0, 180).trimEnd()}…`, attachmentCount: 1, shareCount: 0, locked: false, createdAt: detail.createdAt, updatedAt: detail.updatedAt, archivedAt: null }]);
    assert.equal(quota(adminId), Buffer.byteLength(longBody) + Buffer.byteLength("<h1>unsafe</h1>"));
    assert.equal(fileCount(), 1);
    const downloadPath = `notes/${first.id}/attachments/${detail.attachments[0].id}`;
    const download = await request(downloadPath, admin);
    assert.equal(download.status, 200); assert.equal(download.headers.get("content-type"), "application/octet-stream");
    assert.match(download.headers.get("content-disposition")!, /^attachment;/); assert.equal(await download.text(), "<h1>unsafe</h1>");
    const unsafePreview = await request(`${downloadPath}?preview=1`, admin);
    assert.equal(unsafePreview.headers.get("content-type"), "application/octet-stream");
    assert.match(unsafePreview.headers.get("content-disposition")!, /^attachment;/);
    assert.equal(await unsafePreview.text(), "<h1>unsafe</h1>");
    assert.equal((await request(downloadPath, other)).status, 404);
    assert.equal((await request(`notes/${first.id}`, other, { method: "DELETE" })).status, 404);
    assert.equal((await read<NotesPage>(await request("notes", other), 200)).items.length, 0);

    const memoKey = randomUUID(); const memo = new FormData();
    memo.append("memo", JSON.stringify({ text: "随手备忘", revision: 0, ids: [memoKey] }));
    memo.append(memoKey, new Blob(["memo contents"]), "memo.md");
    const cloud = await read<{ attachments: [{ id: number }]; revision: number }>(await request("memo", admin, { method: "PUT", body: memo }), 200);
    const memoItem = [{ kind: "memo", id: cloud.attachments[0].id }];
    assert.equal((await request("notes", other, { method: "POST", body: form("别人的附件", memoItem) })).status, 404);
    const second = await read<{ id: number }>(await request("notes", admin, { method: "POST", body: form("随手备忘", memoItem) }), 201);
    assert.equal(fileCount(), 3);
    const copied = await read<Note>(await request(`notes/${second.id}`, admin), 200);
    assert.equal((await request(`memo/attachments/${copied.attachments[0].id}`, admin)).status, 404);
    assert.equal((await request(`notes/${second.id}/attachments/${cloud.attachments[0].id}`, admin)).status, 404);
    assert.equal((await request("memo", admin, json("DELETE", { revision: cloud.revision }))).status, 200);
    const copy = await read<Note>(await request(`notes/${second.id}`, admin), 200);
    assert.equal(await (await request(`notes/${second.id}/attachments/${copy.attachments[0].id}`, admin)).text(), "memo contents");

    const timeline = await read<NotesPage>(await request("notes", admin), 200);
    assert.deepEqual(timeline.items.map((note) => note.id), [second.id, first.id]);
    assert.equal(timeline.items[1].truncated, true);
    assert.equal(timeline.items[1].pinned, false);
    assert.equal(timeline.items[1].archivedAt, null);
    const search = await read<NotesPage>(await request(`notes?${new URLSearchParams({ q: "时间轴长文" })}`, admin), 200);
    assert.deepEqual(search.items.map((note) => note.id), [first.id]);
    const edges = [detail.createdAt - 86400000, detail.createdAt, detail.createdAt + 86400000];
    assert.deepEqual(await read(await request(`notes/calendar?${new URLSearchParams({ edges: edges.join(",") })}`, admin), 200), { active: [false, true] });
    assert.equal((await request(`notes/${first.id}`, admin, { method: "PUT", body: form("过时版本", [], [], first.updatedAt - 1) })).status, 409);
    const edit = await read<{ updatedAt: number }>(await request(`notes/${first.id}`, admin, { method: "PUT", body: form("变短了", [], [], first.updatedAt) }), 200);
    const after = await read<NotesPage>(await request("notes", admin), 200);
    assert.deepEqual(after.items.map((note) => note.id), [first.id, second.id]);
    assert.equal(after.items[0].createdAt, detail.createdAt); assert.equal(after.items[0].updatedAt, edit.updatedAt);
    assert.equal((await request(downloadPath, admin)).status, 404);

    const organize = (id: number, change: unknown, cookie = admin) => request(`notes/${id}`, cookie, json("PATCH", change));
    assert.deepEqual(await read(await organize(first.id, { weigh: 40 }), 200), { weigh: 40 });
    assert.deepEqual((await read<NotesPage>(await request("notes?sort=weigh", admin), 200)).items.map(({ id }) => id), [first.id, second.id]);
    assert.deepEqual(await read(await organize(second.id, { pinned: true }), 200), { pinned: true, archivedAt: null });
    assert.deepEqual((await read<NotesPage>(await request("notes?sort=weigh", admin), 200)).items.map(({ id }) => id), [second.id, first.id]);
    assert.deepEqual(await read(await organize(second.id, { pinned: false }), 200), { pinned: false, archivedAt: null });
    assert.deepEqual(await read(await organize(first.id, { weigh: 0 }), 200), { weigh: 0 });
    assert.deepEqual((await read<NotesPage>(await request("notes", admin), 200)).items.map(({ id }) => id), [first.id, second.id]);
    assert.equal((await organize(second.id, { pinned: true }, other)).status, 404);
    assert.equal((await organize(second.id, { archived: true, pinned: true })).status, 400);
    assert.deepEqual(await read(await organize(second.id, { pinned: true }), 200), { pinned: true, archivedAt: null });
    assert.deepEqual((await read<NotesPage>(await request("notes", admin), 200)).items.map(({ id }) => id), [second.id, first.id]);
    assert.deepEqual(await read(await organize(second.id, { pinned: false }), 200), { pinned: false, archivedAt: null });
    assert.deepEqual((await read<NotesPage>(await request("notes", admin), 200)).items.map(({ id }) => id), [first.id, second.id]);
    assert.equal((await organize(second.id, { pinned: true })).status, 200);
    const used = quota(adminId);
    const archived = await read<{ pinned: boolean; archivedAt: number }>(await organize(second.id, { archived: true }), 200);
    assert.equal(archived.pinned, false); assert.ok(archived.archivedAt > 0);
    assert.deepEqual(await read(await organize(second.id, { archived: true }), 200), archived);
    assert.equal((await organize(second.id, { pinned: true })).status, 409);
    assert.equal(quota(adminId), used);
    const term = new URLSearchParams({ q: "随手备忘" });
    assert.deepEqual((await read<NotesPage>(await request("notes", admin), 200)).items.map(({ id }) => id), [first.id]);
    assert.deepEqual((await read<NotesPage>(await request(`notes?${term}`, admin), 200)).items, []);
    term.set("archived", "1");
    assert.deepEqual((await read<NotesPage>(await request(`notes?${term}`, admin), 200)).items.map(({ id }) => id), [second.id]);
    assert.deepEqual((await read<NotesPage>(await request(`notes?${term}`, other), 200)).items, []);
    term.set("edges", [copy.updatedAt - 1, copy.updatedAt, copy.updatedAt + 1].join(","));
    assert.deepEqual(await read(await request(`notes/calendar?${term}`, admin), 200), { active: [false, true] });
    term.delete("archived");
    assert.deepEqual(await read(await request(`notes/calendar?${term}`, admin), 200), { active: [false, false] });
    assert.equal(await (await request(`notes/${second.id}/attachments/${copy.attachments[0].id}`, admin)).text(), "memo contents");
    assert.deepEqual(await read(await organize(second.id, { archived: false }), 200), { pinned: false, archivedAt: null });
    assert.deepEqual(await read<Note>(await request(`notes/${second.id}`, admin), 200), copy);
    assert.deepEqual((await read<NotesPage>(await request("notes?archived=1", admin), 200)).items, []);

    assert.equal((await request(`admin/users/${adminId}/storage-quota`, admin, json("PUT", { storageQuotaMb: 0 }))).status, 200);
    const beforeQuota = quota(adminId); const beforeDisk = fileCount();
    const space = await read<{ code: string }>(await request("notes", admin, { method: "POST", body: form("", [{ kind: "file", key: "file-0" }], [["file-0", "a", "a.txt"]]) }), 413);
    assert.equal(space.code, "STORAGE_QUOTA_EXCEEDED"); assert.equal(quota(adminId), beforeQuota); assert.equal(fileCount(), beforeDisk);
    assert.equal((await request("notes", admin, { method: "POST", body: form("too big") })).status, 413);
    assert.equal((await request("notes", admin, { method: "POST", body: form("", [], [["invalid-part", "a", "a.txt"]]) })).status, 400);
    const otherTitle = "普通用户的自定义标题";
    const otherNote = await read<{ id: number }>(await request("notes", other, { method: "POST", body: form("保留普通用户的笔记", [{ kind: "file", key: "file-0" }], [["file-0", "other", "other.txt"]], undefined, undefined, undefined, otherTitle) }), 201);
    const otherNoteDetail = await read<Note>(await request(`notes/${otherNote.id}`, other), 200);
    const otherFile = `notes/${otherNote.id}/attachments/${otherNoteDetail.attachments[0].id}`;
    assert.equal((await grant(otherId, "disabled")).status, 200);
    assert.equal((await request(`notes/${otherNote.id}`, other)).status, 403);
    assert.equal((await organize(otherNote.id, { archived: true }, other)).status, 403);
    assert.equal((await request(otherFile, other)).status, 403);
    const metadata = { id: otherNote.id, title: otherTitle, ownerUsername: "other", bodyPreview: otherNoteDetail.body, attachmentCount: 1, shareCount: 0, locked: false, createdAt: otherNoteDetail.createdAt, updatedAt: otherNoteDetail.updatedAt, archivedAt: null };
    assert.deepEqual((await adminNotes()).items.map((note) => note.id), [otherNote.id, second.id, first.id]);
    assert.deepEqual((await adminNotes("OTHER")).items, [metadata]);
    assert.deepEqual((await adminNotes(String(otherNote.id))).items, [metadata]);
    assert.deepEqual((await adminNotes("自定义标题")).items, [metadata]);
    assert.equal((await adminNotes("保留普通用户的笔记")).total, 0);
    assert.equal((await request(`notes/${otherNote.id}`, admin)).status, 404);
    assert.equal((await request(otherFile, admin)).status, 404);
    const adminDetailPath = `admin/notes/${otherNote.id}`;
    const adminFilePath = `admin/${otherFile}`;
    for (const path of [adminDetailPath, adminFilePath]) {
      assert.equal((await request(path)).status, 401);
      assert.equal((await request(path, other)).status, 403);
    }
    const adminDetail = await request(adminDetailPath, admin);
    assert.match(adminDetail.headers.get("cache-control")!, /no-store/);
    assert.deepEqual(await read<AdminNoteDetail>(adminDetail, 200), { ...otherNoteDetail, ownerUsername: "other" });
    const adminAttachment = await request(adminFilePath, admin);
    assert.equal(adminAttachment.status, 200);
    assert.match(adminAttachment.headers.get("cache-control")!, /no-store/);
    assert.match(adminAttachment.headers.get("content-disposition")!, /^attachment;/);
    assert.equal(adminAttachment.headers.get("content-type"), "application/octet-stream");
    assert.equal(adminAttachment.headers.get("x-content-type-options"), "nosniff");
    assert.equal(await adminAttachment.text(), "other");
    assert.equal((await request(`admin/notes/${second.id}/attachments/${otherNoteDetail.attachments[0].id}`, admin)).status, 404);
    assert.equal((await request("admin/notes/999999", admin)).status, 404);
    assert.equal((await request(adminDetailPath, other, { method: "DELETE" })).status, 403);
    assert.equal((await request(`notes/${second.id}`, admin)).status, 200);
    assert.equal((await grant(otherId, "enabled")).status, 200);
    assert.equal(await (await request(otherFile, other)).text(), "other");
    assert.equal((await request(`notes/${otherNote.id}`, other, { method: "DELETE" })).status, 200);
    assert.equal((await request(adminDetailPath, admin)).status, 404);
    assert.equal((await request(adminFilePath, admin)).status, 404);
    assert.equal((await request(`notes/${second.id}`, admin, { method: "DELETE" })).status, 200);
    assert.equal((await request(`notes/${first.id}`, admin, { method: "DELETE" })).status, 200);
    assert.equal(quota(adminId), 0); assert.equal(fileCount(), 0);

    assert.equal((await request(`admin/users/${adminId}/storage-quota`, admin, json("PUT", { storageQuotaMb: 200 }))).status, 200);
    const tenFiles = Array.from({ length: 10 }, (_, i): [string, string, string] => [`file-${i}`, "a", `附件 ${i + 1}.txt`]);
    const tenItems = tenFiles.map(([key]) => ({ kind: "file", key }));
    const ten = await read<{ id: number }>(await request("notes", admin, { method: "POST", body: form("", tenItems, tenFiles) }), 201);
    assert.equal((await read<Note>(await request(`notes/${ten.id}`, admin), 200)).attachments.length, 10);
    const tooMany = form("", tenItems, tenFiles);
    tooMany.append("file-10", new Blob(["x"]), "extra.txt");
    assert.equal((await request("notes", admin, { method: "POST", body: tooMany })).status, 413);
    assert.equal(fileCount(), 10);
    assert.equal((await request(`notes/${ten.id}`, admin, { method: "DELETE" })).status, 200);

    const video = new Uint8Array([0, 1, 2, 3, 4, 5]);
    const videoForm = form("", [{ kind: "file", key: "file-0" }]);
    videoForm.append("file-0", new Blob([video], { type: "video/mp4" }), "video.mp4");
    const videoNote = await read<{ id: number }>(await request("notes", admin, { method: "POST", body: videoForm }), 201);
    const videoDetail = await read<Note>(await request(`notes/${videoNote.id}`, admin), 200);
    const videoPath = `notes/${videoNote.id}/attachments/${videoDetail.attachments[0].id}`;
    const videoPreview = await request(`${videoPath}?preview=1`, admin, { headers: { Range: "bytes=1-3" } });
    assert.equal(videoPreview.status, 206);
    assert.equal(videoPreview.headers.get("content-type"), "video/mp4");
    assert.equal(videoPreview.headers.get("content-range"), "bytes 1-3/6");
    assert.deepEqual(new Uint8Array(await videoPreview.arrayBuffer()), video.subarray(1, 4));
    assert.equal((await request(`${videoPath}?preview=1`, other)).status, 404);
    assert.equal((await request(`${videoPath}?preview=1`)).status, 401);
    const videoDownload = await request(videoPath, admin);
    assert.equal(videoDownload.headers.get("content-type"), "application/octet-stream");
    assert.deepEqual(new Uint8Array(await videoDownload.arrayBuffer()), video);
    assert.equal((await request(`notes/${videoNote.id}`, admin, { method: "DELETE" })).status, 200);

    const sql = new Database(filename);
    try {
      const insert = sql.prepare("INSERT INTO notes (user_id, body, created_at, updated_at, pinned) VALUES (?, ?, ?, ?, ?)");
      sql.transaction(() => {
        const time = 1700000000000;
        for (let i = 0; i < 21; i++) {
          insert.run(adminId, `同一时间 ${i}`, time + (i === 0 ? 1 : 0), time + (i === 0 || i === 20 ? 1 : 0), i < 20 ? 1 : 0);
        }
      })();
    } finally { sql.close(); }
    const firstPage = await read<NotesPage>(await request("notes", admin), 200);
    assert.equal(firstPage.items.length, 20); assert.ok(firstPage.nextCursor);
    const lastPage = await read<NotesPage>(await request(`notes?${new URLSearchParams({ cursor: firstPage.nextCursor })}`, admin), 200);
    const ids = [...firstPage.items, ...lastPage.items].map(({ id }) => id);
    assert.equal(ids.length, 21); assert.equal(new Set(ids).size, 21);
    const byId = [...ids].sort((left, right) => right - left);
    assert.deepEqual(ids, [byId.at(-1), ...byId.slice(1, -1), byId[0]]);
    assert.ok(firstPage.items.every(({ pinned }) => pinned));
    assert.equal(lastPage.items[0].pinned, false);
    assert.equal(lastPage.nextCursor, null);
    const adminFirst = await adminNotes("ADMIN"); const adminMiddle = await adminNotes("admin", 2); const adminLast = await adminNotes("admin", 999);
    assert.equal(adminFirst.total, 21); assert.equal(adminFirst.items.length, 10);
    assert.equal(adminFirst.items[0].title, "");
    assert.equal(adminLast.page, 3);
    const byCreatedDesc = [byId.at(-1)!, ...byId.slice(0, -1)];
    const byUpdatedDesc = [byId[0], byId.at(-1)!, ...byId.slice(1, -1)];
    assert.deepEqual([...adminFirst.items, ...adminMiddle.items, ...adminLast.items].map((note) => note.id), byCreatedDesc);
    for (const [sort, direction, expected] of [
      ["createdAt", "asc", [...byCreatedDesc].reverse()],
      ["updatedAt", "desc", byUpdatedDesc],
      ["updatedAt", "asc", [...byUpdatedDesc].reverse()],
    ] as const) {
      const pages = await Promise.all([1, 2, 3].map((page) => adminNotes("admin", page, "active", { sort, direction })));
      assert.deepEqual(pages.flatMap(({ items }) => items.map(({ id }) => id)), expected);
    }

    const customPassword = "自定义访问密码🔒";
    const secretBody = "secret-note-content-" + "私密正文".repeat(2000);
    const firstHint = "11 月项目复盘";
    const updatedHint = "项目资料 · 已归档前整理";
    const createWithHint = (accessPassword: string | undefined, hint: string) => request("notes", other, {
      method: "POST", body: form("验证提示", [], [], undefined, accessPassword, hint),
    });
    assert.equal((await createWithHint(undefined, firstHint)).status, 400);
    assert.equal((await createWithHint("", "字".repeat(NOTE_ACCESS_HINT_MAX_LENGTH + 1))).status, 400);
    assert.equal((await createWithHint("", "第一行\n第二行")).status, 400);
    const custom = await read<NoteSaveResult>(await request("notes", other, {
      method: "POST", body: form(secretBody, [{ kind: "file", key: "file-0" }], [["file-0", "秘密附件", "private.txt"]], undefined, customPassword, `  ${firstHint}  `, "加密项目笔记"),
    }), 201);
    const fallback = await read<typeof custom>(await request("notes", other, { method: "POST", body: form("登录密码笔记", [], [], undefined, "") }), 201);
    assert.equal(custom.locked, true); assert.equal(fallback.locked, true);
    assert.equal(custom.accessHint, firstHint); assert.equal(fallback.accessHint, null);
    const stored = new Database(filename, { readonly: true });
    let attachmentId: number;
    try {
      const values = stored.prepare("SELECT access_password FROM notes WHERE user_id = ? ORDER BY id").pluck().all(otherId);
      const [customPolicy, storedHint] = String(values[0]).split("\n");
      assert.match(customPolicy, /^custom:[0-9a-f]{64}:[0-9a-f]{64}$/);
      assert.equal(storedHint, firstHint);
      assert.match(String(values[1]), /^login:[0-9a-f]{64}$/);
      attachmentId = Number(stored.prepare("SELECT id FROM attachments WHERE note_id = ?").pluck().get(custom.id));
    } finally { stored.close(); }
    const customPath = `notes/${custom.id}`; const fallbackPath = `notes/${fallback.id}`;
    const customDownload = `${customPath}/attachments/${attachmentId}`;
    const unlock = (path: string, cookie: string, password: string) => request(`${path}/unlock`, cookie, json("POST", { password }));
    const relock = (path: string, cookie: string, hint: string) => request(`${path}/lock`, cookie, json("POST", { accessHint: hint }));
    const lockedPage = await read<NotesPage>(await request("notes", other), 200);
    assert.deepEqual(lockedPage.items.map(({ id, passwordMode, accessHint, body, attachments, locked, truncated }) => ({ id, passwordMode, accessHint, body, attachments, locked, truncated })), [
      { id: fallback.id, passwordMode: "login", accessHint: null, body: "", attachments: [], locked: true, truncated: false },
      { id: custom.id, passwordMode: "custom", accessHint: firstHint, body: "", attachments: [], locked: true, truncated: false },
    ]);
    assert.equal((await request("notes")).status, 401);
    assert.equal((await read<NotesPage>(await request("notes", admin), 200)).items.some((note) => note.accessHint === firstHint), false);
    const secretQuery = new URLSearchParams({ q: "secret-note-content" });
    const calendarParams = new URLSearchParams(secretQuery); calendarParams.set("edges", `${custom.updatedAt - 1},${custom.updatedAt + 1}`);
    assert.deepEqual((await read<NotesPage>(await request(`notes?${secretQuery}`, other), 200)).items, []);
    assert.deepEqual(await read(await request(`notes/calendar?${calendarParams}`, other), 200), { active: [false] });
    assert.equal((await read<{ code: string }>(await request(customPath, other), 423)).code, "NOTE_LOCKED");
    assert.equal((await request(customDownload, other)).status, 423);
    assert.equal((await relock(customPath, other, "不能在锁定时更改提示")).status, 423);
    assert.equal((await request(customPath, other, { method: "PUT", body: form("bypass", [], [], custom.updatedAt, null) })).status, 423);
    assert.equal((await request(customPath, other, { method: "DELETE" })).status, 423);
    assert.equal((await organize(custom.id, { pinned: true }, other)).status, 423);
    assert.equal((await unlock(customPath, admin, customPassword)).status, 404);
    assert.equal((await unlock(customPath, other, account("other").password)).status, 400);
    assert.equal((await unlock(fallbackPath, other, customPassword)).status, 400);
    const unlocked = await read<NotesPage["items"][number]>(await unlock(customPath, other, customPassword), 200);
    assert.equal(unlocked.locked, false); assert.equal(unlocked.truncated, true); assert.equal(unlocked.body, secretBody.slice(0, NOTE_PREVIEW_LENGTH));
    assert.equal(unlocked.accessHint, firstHint);
    assert.equal((await unlock(fallbackPath, other, account("other").password)).status, 200);
    assert.equal((await read<Note>(await request(customPath, other), 200)).body, secretBody);
    assert.equal(await (await request(customDownload, other)).text(), "秘密附件");
    assert.equal((await read<NotesPage>(await request(`notes?${secretQuery}`, other), 200)).items[0].truncated, true);
    assert.deepEqual(await read(await request(`notes/calendar?${calendarParams}`, other), 200), { active: [true] });
    const [adminProtected] = (await adminNotes(String(custom.id))).items;
    assert.equal(adminProtected.title, "加密项目笔记");
    assert.equal(adminProtected.locked, true); assert.equal(adminProtected.bodyPreview, ""); assert.equal(adminProtected.attachmentCount, null);
    assert.equal(Object.hasOwn(adminProtected, "accessHint"), false);
    assert.equal(JSON.stringify(adminProtected).includes(firstHint), false);
    const managedPath = `admin/${customPath}`;
    const managedDownload = `admin/${customDownload}`;
    assert.equal((await request(managedPath)).status, 401);
    assert.equal((await request(managedPath, other)).status, 403);
    assert.equal((await request(managedDownload, other)).status, 403);
    const protectedResponse = await request(managedPath, admin);
    assert.match(protectedResponse.headers.get("cache-control") ?? "", /no-store/);
    const managed = await read<AdminNoteDetail>(protectedResponse, 200);
    assert.equal(managed.locked, true);
    assert.equal(managed.passwordMode, "custom");
    assert.equal(managed.body, secretBody);
    assert.equal(managed.ownerUsername, "other");
    assert.deepEqual(managed.attachments.map(({ id }) => id), [attachmentId]);
    assert.equal(Object.hasOwn(managed, "accessPassword"), false);
    assert.equal(Object.hasOwn(managed, "requirement"), false);
    assert.equal(await (await request(managedDownload, admin)).text(), "秘密附件");
    const managedFallback = await read<AdminNoteDetail>(await request(`admin/${fallbackPath}`, admin), 200);
    assert.equal(managedFallback.locked, true);
    assert.equal(managedFallback.passwordMode, "login");
    const otherSession = await login("auth/login", "other");
    assert.ok((await read<NotesPage>(await request("notes", otherSession), 200)).items.every((note) => note.locked));
    assert.equal((await unlock(customPath, otherSession, customPassword)).status, 200);
    const keepFiles = [{ kind: "note", id: attachmentId }];
    const blockedEdit = await read<{ error: string }>(await request(customPath, other, {
      method: "PUT", body: form(secretBody, keepFiles, [], custom.updatedAt, undefined, updatedHint),
    }), 400);
    assert.match(blockedEdit.error, /重新上锁/);
    assert.equal((await relock(customPath, other, "字".repeat(NOTE_ACCESS_HINT_MAX_LENGTH + 1))).status, 400);
    assert.equal((await read<Note>(await request(customPath, other), 200)).accessHint, firstHint);
    assert.deepEqual(await read(await relock(customPath, other, `  ${updatedHint}  `), 200), { ok: true, accessHint: updatedHint });
    assert.equal((await read<Note>(await request(customPath, otherSession), 200)).accessHint, updatedHint);
    assert.equal((await request(customDownload, other)).status, 423);
    const lockedWithNewHint = (await read<NotesPage>(await request("notes", other), 200)).items.find((note) => note.id === custom.id);
    assert.equal(lockedWithNewHint?.locked, true); assert.equal(lockedWithNewHint?.accessHint, updatedHint); assert.equal(lockedWithNewHint?.body, "");
    assert.equal(lockedWithNewHint?.updatedAt, custom.updatedAt);
    assert.equal((await unlock(customPath, other, customPassword)).status, 200);
    const changed = await read<typeof custom>(await request(customPath, other, {
      method: "PUT", body: form(secretBody, keepFiles, [], custom.updatedAt, "changed password"),
    }), 200);
    assert.equal(changed.locked, true); assert.equal(changed.accessHint, updatedHint);
    assert.equal((await request(customDownload, otherSession)).status, 423);
    assert.equal((await unlock(customPath, other, customPassword)).status, 400);
    assert.equal((await unlock(customPath, other, "changed password")).status, 200);
    assert.equal((await request(`${customPath}/lock`, other, { method: "POST" })).status, 200);
    assert.equal((await request(customDownload, other)).status, 423);
    assert.equal((await unlock(customPath, other, "changed password")).status, 200);
    assert.ok((await read<NotesPage>(await request("notes", other), 200)).items.every((note) => !note.locked));
    assert.equal((await request("auth/lock", other, { method: "POST" })).status, 200);
    assert.equal((await request(customPath, other)).status, 401);
    assert.equal((await request(fallbackPath, other)).status, 401);
    const relogged = await login("auth/login", "other");
    const relocked = await read<NotesPage>(await request("notes", relogged), 200);
    assert.ok(relocked.items.every((note) => note.locked));
    assert.equal(relocked.items.find((note) => note.id === custom.id)?.accessHint, updatedHint);
    assert.equal((await unlock(customPath, relogged, "changed password")).status, 200);
    const cleared = await read<typeof custom>(await request(customPath, relogged, {
      method: "PUT", body: form(secretBody, [{ kind: "note", id: attachmentId }], [], changed.updatedAt, null),
    }), 200);
    assert.equal(cleared.locked, false); assert.equal(cleared.accessHint, null);
    assert.equal((await read<Note>(await request(customPath, otherSession), 200)).passwordMode, null);
    assert.equal((await unlock(fallbackPath, relogged, account("other").password)).status, 200);
    assert.deepEqual(await read(await relock(fallbackPath, relogged, firstHint), 200), { ok: true, accessHint: firstHint });
    assert.equal((await read<NotesPage>(await request("notes", relogged), 200)).items.find((note) => note.id === fallback.id)?.accessHint, firstHint);
    assert.equal((await unlock(fallbackPath, relogged, account("other").password)).status, 200);
    assert.deepEqual(await read(await relock(fallbackPath, relogged, ""), 200), { ok: true, accessHint: null });
    const fallbackAfterClear = (await read<NotesPage>(await request("notes", relogged), 200)).items.find((note) => note.id === fallback.id);
    assert.equal(fallbackAfterClear?.accessHint, null);
    assert.equal(fallbackAfterClear?.locked, true);
    assert.equal(fallbackAfterClear?.passwordMode, "login");

    // Menu actions write only access settings, without replacing the body or attachments.
    const setAccess = (cookie: string, change: unknown) => request(`${customPath}/access`, cookie, json("PATCH", change));
    const protect = { action: "protect", accessPassword: "", accessHint: `  ${firstHint}  ` };
    const replace = { action: "change", accessPassword: "menu-access-password" };
    assert.equal((await setAccess("", protect)).status, 401);
    assert.equal((await setAccess(admin, protect)).status, 404);
    assert.equal((await setAccess(relogged, replace)).status, 409);
    assert.equal((await setAccess(relogged, { ...protect, accessHint: "第一行\n第二行" })).status, 400);
    const storageBeforeAccessChange = quota(otherId); const filesBeforeAccessChange = fileCount();
    assert.deepEqual(await read(await setAccess(relogged, protect), 200), { passwordMode: "login", accessHint: firstHint });
    assert.equal((await setAccess(relogged, protect)).status, 409);
    assert.equal((await setAccess(relogged, replace)).status, 423);
    assert.equal((await request(customDownload, relogged)).status, 423);
    assert.equal((await unlock(customPath, relogged, account("other").password)).status, 200);
    assert.equal((await unlock(customPath, otherSession, account("other").password)).status, 200);
    assert.equal((await setAccess(relogged, { ...replace, accessHint: "不能通过改密修改提示" })).status, 400);
    assert.deepEqual(await read(await setAccess(relogged, replace), 200), { passwordMode: "custom", accessHint: firstHint });
    assert.equal((await request(customPath, relogged)).status, 423);
    assert.equal((await request(customDownload, otherSession)).status, 423);
    assert.equal((await unlock(customPath, relogged, account("other").password)).status, 400);
    assert.equal((await unlock(customPath, relogged, replace.accessPassword)).status, 200);
    const reopened = await read<Note>(await request(customPath, relogged), 200);
    assert.equal(reopened.body, secretBody);
    assert.equal(reopened.updatedAt, cleared.updatedAt);
    assert.equal(reopened.accessHint, firstHint);
    assert.deepEqual(reopened.attachments.map(({ id }) => id), [attachmentId]);
    const preservedFile = await request(customDownload, relogged);
    assert.equal(preservedFile.status, 200);
    assert.equal(await preservedFile.text(), "秘密附件");
    assert.equal(quota(otherId), storageBeforeAccessChange);
    assert.equal(fileCount(), filesBeforeAccessChange);

    // Administrators can manage a locked note without its old password or an owner unlock grant.
    const adminAccess = (cookie: string, input: unknown) => request(`${managedPath}/access`, cookie, json("PATCH", input));
    const adminPassword = "admin-set-note-password";
    const adminChange = { action: "change", accessPassword: adminPassword };
    const adminRemove = { action: "remove" };
    assert.equal((await adminAccess("", adminChange)).status, 401);
    assert.equal((await adminAccess(otherSession, adminChange)).status, 403);
    assert.equal((await adminAccess(otherSession, adminRemove)).status, 403);
    assert.equal((await request(`${managedPath}/access`, admin, { ...json("PATCH", adminChange), headers: { Origin: "https://untrusted.example", "Content-Type": "application/json" } })).status, 403);
    assert.equal((await adminAccess(admin, { ...adminChange, accessPassword: "" })).status, 400);
    assert.equal((await adminAccess(admin, { ...adminRemove, accessPassword: adminPassword })).status, 400);
    assert.equal((await request("admin/notes/999999/access", admin, json("PATCH", adminChange))).status, 404);

    const adminChanged = await read<AdminNoteDetail>(await adminAccess(admin, adminChange), 200);
    assert.equal(adminChanged.locked, true);
    assert.equal(adminChanged.passwordMode, "custom");
    assert.equal(adminChanged.accessHint, firstHint);
    assert.ok(adminChanged.updatedAt > reopened.updatedAt);
    assert.deepEqual(adminChanged.attachments, reopened.attachments);
    assert.equal(adminChanged.body, secretBody);
    assert.equal(JSON.stringify(adminChanged).includes(adminPassword), false);
    assert.equal((await request(customPath, relogged)).status, 423);
    assert.equal((await request(customDownload, relogged)).status, 423);
    assert.equal((await unlock(customPath, relogged, replace.accessPassword)).status, 400);
    assert.equal((await unlock(customPath, relogged, adminPassword)).status, 200);
    assert.equal((await request(customPath, otherSession)).status, 423);
    const [changedSummary] = (await adminNotes(String(custom.id))).items;
    assert.equal(changedSummary.locked, true);
    assert.equal(changedSummary.bodyPreview, "");
    assert.equal(changedSummary.updatedAt, adminChanged.updatedAt);

    const adminCleared = await read<AdminNoteDetail>(await adminAccess(admin, adminRemove), 200);
    assert.equal(adminCleared.locked, false);
    assert.equal(adminCleared.passwordMode, null);
    assert.equal(adminCleared.accessHint, null);
    assert.ok(adminCleared.updatedAt > adminChanged.updatedAt);
    assert.equal((await read<Note>(await request(customPath, otherSession), 200)).body, secretBody);
    assert.equal(await (await request(customDownload, otherSession)).text(), "秘密附件");
    assert.deepEqual(adminCleared.attachments, reopened.attachments);
    const [clearedSummary] = (await adminNotes(String(custom.id))).items;
    assert.equal(clearedSummary.locked, false);
    assert.ok(clearedSummary.bodyPreview.startsWith("secret-note-content"));
    assert.equal(clearedSummary.attachmentCount, 1);
    assert.equal((await adminAccess(admin, adminRemove)).status, 409);
    assert.equal((await adminAccess(admin, adminChange)).status, 409);
    assert.equal((await request(customPath, relogged, {
      method: "PUT", body: form(secretBody, [{ kind: "note", id: attachmentId }], [], adminChanged.updatedAt, adminPassword),
    })).status, 409);
    assert.equal(quota(otherId), storageBeforeAccessChange);
    assert.equal(fileCount(), filesBeforeAccessChange);

    const { token, id: publicShareId } = await read<{ token: string; id: number }>(await request(`${customPath}/shares`, relogged, json("POST", {})), 201);
    const sharePassword = "shared-note-password";
    const extraShare = await read<{ id: number; token: string }>(await request(`${customPath}/shares`, relogged, json("POST", { accessPassword: sharePassword })), 201);
    assert.equal((await adminNotes(String(custom.id))).items[0].shareCount, 2);
    const visit = (shareToken: string, linkId: number, ip: string, cookie = "") => request(`share/${shareToken}/visit`, cookie, {
      ...json("POST", { linkId }), headers: { "Content-Type": "application/json", "X-Real-IP": ip },
    });
    assert.equal((await visit(token, extraShare.id, "192.0.2.10")).status, 404);
    assert.equal((await visit(extraShare.token, extraShare.id, "192.0.2.10")).status, 404);
    const verifiedShare = await request(`share/${extraShare.token}/verify`, "", json("POST", { password: sharePassword }));
    assert.equal(verifiedShare.status, 200);
    assert.equal((await visit(extraShare.token, extraShare.id, "192.0.2.10", verifiedShare.headers.getSetCookie()[0].split(";")[0])).status, 204);
    const visits = await Promise.all(["192.0.2.10", "::ffff:192.0.2.10", "2001:DB8:0:0:0:0:0:1", "2001:db8::1", "invalid"].map((ip) => visit(token, publicShareId, ip)));
    assert.ok(visits.every((response) => response.status === 204));
    const visitorPath = `${managedPath}/shares/${publicShareId}/visitors`;
    assert.equal((await request(visitorPath)).status, 401);
    assert.equal((await request(visitorPath, relogged)).status, 403);
    assert.equal((await request(`admin/notes/${second.id}/shares/${publicShareId}/visitors`, admin)).status, 404);
    const visitorPage = await read<NoteLinkVisitorPage>(await request(visitorPath, admin), 200);
    assert.equal(visitorPage.visitCount, 5);
    assert.equal(visitorPage.total, 2);
    assert.deepEqual(visitorPage.items.map(({ ip, visitCount }) => [ip, visitCount]).sort(), [["192.0.2.10", 2], ["2001:db8::1", 2]]);
    const ownerShares = await read<NoteLinkSummary[]>(await request(`${customPath}/shares`, relogged), 200);
    const publicShare = ownerShares.find(({ id }) => id === publicShareId)!;
    assert.equal(publicShare.visitCount, 5);
    assert.equal(publicShare.visitorCount, 2);
    assert.equal(JSON.stringify(ownerShares).includes("192.0.2.10"), false);
    assert.deepEqual(await read(await request(`${managedPath}/shares/${extraShare.id}`, admin, { method: "DELETE" }), 200), { ok: true });
    assert.equal((await request(`${managedPath}/shares/${extraShare.id}/visitors`, admin)).status, 404);
    assert.equal((await adminNotes(String(custom.id))).items[0].shareCount, 1);
    assert.equal((await request(`share/${token}`)).status, 200);
    assert.equal((await organize(custom.id, { pinned: true }, relogged)).status, 200);
    assert.equal((await setAccess(relogged, protect)).status, 200);
    assert.equal((await request(customPath, relogged)).status, 423);

    const adminArchive = (actor: string, archived: boolean) => request(`${managedPath}/archive`, actor, json("PATCH", { archived }));
    assert.equal((await adminArchive("", true)).status, 401);
    assert.equal((await adminArchive(otherSession, true)).status, 403);
    const adminArchived = await read<{ archivedAt: number; pinned: boolean }>(await adminArchive(admin, true), 200);
    assert.ok(adminArchived.archivedAt > 0);
    assert.equal(adminArchived.pinned, false);
    assert.deepEqual(await read(await adminArchive(admin, true), 200), adminArchived);
    const [archivedSummary] = (await adminNotes("加密项目", 1, "archived")).items;
    assert.equal(archivedSummary.id, custom.id);
    assert.equal(archivedSummary.archivedAt, adminArchived.archivedAt);
    assert.equal(archivedSummary.updatedAt, adminCleared.updatedAt);
    assert.equal(archivedSummary.shareCount, 1);
    assert.equal((await adminNotes("加密项目", 1, "active")).total, 0);
    assert.equal((await read<{ state: string }>(await request(`share/${token}`), 200)).state, "ok");
    assert.deepEqual(await read(await adminArchive(admin, false), 200), { archivedAt: null, pinned: false });
    assert.equal((await adminNotes("加密项目", 1, "active")).items[0].id, custom.id);
    assert.equal((await adminNotes("加密项目", 1, "archived")).total, 0);

    assert.equal((await adminArchive(admin, true)).status, 200);
    assert.equal((await request(managedPath, "", { method: "DELETE" })).status, 401);
    assert.equal((await request(managedPath, otherSession, { method: "DELETE" })).status, 403);
    assert.equal((await request(managedPath, admin, { method: "DELETE", headers: { Origin: "https://untrusted.example" } })).status, 403);
    assert.deepEqual(await read(await request(managedPath, admin, { method: "DELETE" }), 200), { ok: true });
    assert.equal((await request(managedPath, admin, { method: "DELETE" })).status, 404);
    assert.equal((await request(customPath, relogged)).status, 404);
    assert.equal((await request(managedDownload, admin)).status, 404);
    assert.deepEqual(await read(await request(`share/${token}`), 200), { state: "missing" });
    assert.equal((await adminNotes("加密项目", 1, "archived")).total, 0);
    assert.equal(fileCount(), filesBeforeAccessChange - 1);
    assert.equal(quota(otherId), storageBeforeAccessChange - Buffer.byteLength(secretBody) - Buffer.byteLength("秘密附件"));
    assert.equal((await adminNotes(String(fallback.id))).items[0].id, fallback.id);
  } finally { if (child.exitCode === null) { const stopped = once(child, "exit"); child.kill(); await stopped; } }
});
