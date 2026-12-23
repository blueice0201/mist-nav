import { NextRequest, NextResponse } from "next/server";
import { AppError as TransportError, failureDetail } from "@/server/app-error";
import { BITWARDEN_IMPORT_MAX_BYTES, bitwardenImportRequest } from "@/lib/bitwarden-import";
import { bitwardenExportRequest, serializeBitwardenExport } from "@/lib/bitwarden-export";
import { SYNC_BODY_MAX_BYTES, SYNC_SYSTEM_VERSION_HEADER } from "@/lib/sync";
import { attachmentStorageKey } from "@/server/storage/attachment-key";
import { and, eq } from "drizzle-orm";
import { z, ZodError } from "zod";
import { AppError, COOKIE, initializedAsync, getUser, getUserAsync, userProfile, updateProfileAsync, updateAccountInfoAsync, accountEmailVerificationStatusAsync, sendAccountEmailCodeAsync, updatePreferences, lockSessionAsync, sessionForAsync, login, register, registrationEmailVerificationEnabled, sendRegistrationEmailCodeAsync, startTwoFactor, enableTwoFactorAsync, manageTwoFactor, cancelTwoFactorSetupAsync, changePassword, assertActiveSession, persistSessionStateAsync } from "@/server/auth";
import { DEVICE_COOKIE, DEVICE_TTL, deviceSecret, makeDeviceToken } from "@/server/device-trust";
import { db } from "@/server/db";
import { credentials, sites, certificates } from "@/server/schema";
import { bitwardenExportNeedsKey, deleteCategory, exportVault, getPublicVaultAsync, getVaultAsync, getSiteClicks, importBitwardenSites, readBitwardenExportSites, recordSiteClick, reorderCategories, requireCredential, requireSite, revealCredential, revealSiteLogin, revealSiteTotp, saveCategory, saveCredential, saveSite, setSiteArchived, setSitePinned } from "@/server/repository";
import { storedSiteAccessPassword, unlockOwnSite, unlockPublicSite } from "@/server/site-access";
import { SITE_ACCESS_PASSWORD_MAX_LENGTH } from "@/lib/sites";
import { categoryInput, categoryOrderInput, credentialInput, siteInput, certificateInput, httpUrl } from "@/lib/validation";
import { requireCertificate, saveCertificate } from "@/server/repository";
import { cloudflareCertificateChecksDisabled } from "@/server/monitor-plan";
import { isCloudflareTarget } from "@/server/runtime";
import { mailSettingsInput } from "@/lib/mail-settings";
import { registerInput, loginInput, profileInput, accountInfoInput, accountEmailCodeInput, registrationEmailCodeInput, preferencesInput, reauthInput, confirmTwoFactorInput, manageTwoFactorInput, changePasswordInput } from "@/lib/account";
import { siteSettingsInput } from "@/lib/site-settings";
import { getSiteSettingsAsync, saveSiteSettingsAsync } from "@/server/site-settings";
import { archiveAdminNote, deleteAdminNote, deleteAdminSite, getAdminNote, getAdminNoteAttachment, getAdminSite, listAdmin, listImportUsers, requireAdmin, setCertificateAccess, setNotesAccess, setStorageQuota, setUserStatus, updateAdminNoteAccess, updateAdminSite, updateAdminUser } from "@/server/admin";
import { adminNoteAccessInput, adminNoteArchiveFilter, adminNoteArchiveInput, adminNoteSortDirection, adminNoteSortField, adminSections, adminSiteInput, adminStorageQuotaInput, adminUserInput, adminUserStatusInput } from "@/lib/admin";
import { deleteMemoAsync, getMemo, getMemoAttachment, saveMemo } from "@/server/memo";
import { MEMO_TOTAL_LIMIT } from "@/lib/memo";
import { NOTE_PASSWORD_MAX_LENGTH, NOTES_PAGE_SIZE, noteAttachmentMedia } from "@/lib/notes";
import { deleteNoteAsync, getNote, getNoteAttachment, listNotes, noteBodyBudget, noteCalendar, organizeNote, reorderNotes, requireNotesAccess, saveNote } from "@/server/notes";
import { accessHintInput, noteAccessInput, relockNote, unlockNote, updateNoteAccess } from "@/server/note-access";
import { adminClearNoteLinkPassword, adminDeleteNoteLink, adminListNoteLinks, adminListNoteLinkVisitors, createNoteLink, deleteNoteLink, listNoteLinks, readShareAttachment, recordShareVisit, resolveShareView, shareCookieName, verifyShareLink } from "@/server/note-links";
import { shareVisitorIp } from "@/server/share-visitor-ip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store, private", "Pragma": "no-cache" } });
}
async function body(req: NextRequest) {
  if (!req.headers.get("content-type")?.includes("application/json")) throw new AppError("请使用 JSON 请求", 415);
  if (Number(req.headers.get("content-length") || 0) > 100000) throw new AppError("请求内容过大", 413);
  const reader = req.body?.getReader();
  if (!reader) throw new AppError("请求内容为空");
  const chunks: Uint8Array[] = []; let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > 100000) { await reader.cancel(); throw new AppError("请求内容过大", 413); }
    chunks.push(value);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new AppError("请求内容无效"); }
}
async function syncBody(req: NextRequest) {
  if (!req.headers.get("content-type")?.includes("application/json")) throw new AppError("请使用 JSON 请求", 415);
  const declared = Number(req.headers.get("content-length") || 0);
  if (declared > SYNC_BODY_MAX_BYTES) throw new AppError("同步内容过大", 413, "SYNC_TOO_LARGE");
  const reader = req.body?.getReader();
  if (!reader) throw new AppError("请求内容为空");
  const chunks: Uint8Array[] = []; let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > SYNC_BODY_MAX_BYTES) { await reader.cancel(); throw new AppError("同步内容过大", 413, "SYNC_TOO_LARGE"); }
    chunks.push(value);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new AppError("请求内容无效"); }
}
async function importBody(req: NextRequest) {
  if (!req.headers.get("content-type")?.includes("application/json")) throw new AppError("请使用 JSON 请求", 415);
  const declared = Number(req.headers.get("content-length") || 0);
  if (declared > BITWARDEN_IMPORT_MAX_BYTES) throw new AppError("导入文件过大", 413);
  const reader = req.body?.getReader();
  if (!reader) throw new AppError("请求内容为空");
  const chunks: Uint8Array[] = []; let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > BITWARDEN_IMPORT_MAX_BYTES) { await reader.cancel(); throw new AppError("导入文件过大", 413); }
    chunks.push(value);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new AppError("请求内容无效"); }
}
async function syncDeps() {
  const [{ getDatabase }, { getObjectStorage }, { unwrapPasswordKeyAsync }, sync] = await Promise.all([
    import("@/server/db/provider"), import("@/server/storage/provider"), import("@/server/password-reset-key-async"), import("@/server/sync-transfer"),
  ]);
  return { ...sync, deps: { database: await getDatabase(), storage: await getObjectStorage(), accountKey: unwrapPasswordKeyAsync } };
}
function recordId(value: string) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new AppError("记录不存在", 404);
  return id;
}
async function memoForm(req: NextRequest) {
  if (!req.headers.get("content-type")?.startsWith("multipart/form-data;")) throw new AppError("请使用附件表单上传", 415);
  const limit = MEMO_TOTAL_LIMIT + 1024 * 1024;
  if (Number(req.headers.get("content-length") || 0) > limit) throw new AppError("附件总大小不能超过 100MB", 413);
  const reader = req.body?.getReader(); if (!reader) throw new AppError("请求内容为空");
  let length = 0;
  const stream = new ReadableStream({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) { controller.close(); return; }
      length += value.byteLength;
      if (length > limit) { await reader.cancel(); controller.error(new AppError("附件总大小不能超过 100MB", 413)); return; }
      controller.enqueue(value);
    },
    cancel() { return reader.cancel(); },
  });
  try { return await new Response(stream, { headers: { "Content-Type": req.headers.get("content-type")! } }).formData(); }
  catch (error) { if (error instanceof AppError) throw error; throw new AppError("附件表单无效"); }
}
async function serveAttachment(req: NextRequest, file: { data: string; name: string; type: string }, mode: "note" | "memo") {
  const { getObjectStorage } = await import("@/server/storage/provider");
  const storage = await getObjectStorage();
  const info = await storage.head(attachmentStorageKey(file));
  if (!info) throw new AppError("附件文件不存在", 404);
  let header = new Uint8Array();
  if (info.size > 0) {
    const sample = await storage.get(attachmentStorageKey(file), { start: 0, end: Math.min(31, info.size - 1) });
    if (!sample) throw new AppError("附件文件不存在", 404);
    header = new Uint8Array(await new Response(sample.body).arrayBuffer());
  }
  const media = noteAttachmentMedia(file.name, file.type, header);
  const preview = mode === "note" && req.nextUrl.searchParams.get("preview") === "1" && media.kind !== "file";
  const rangeAllowed = mode === "memo" || preview;
  const mediaAllowed = preview || (mode === "memo" && (media.kind === "image" || media.kind === "video"));
  const headers = new Headers({ "Cache-Control": "no-store, private", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox", "Content-Type": mediaAllowed ? media.type : "application/octet-stream",
    "Content-Disposition": `attachment; filename="attachment"; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)}` });
  if (rangeAllowed) headers.set("Accept-Ranges", "bytes");
  let start = 0; let end = info.size - 1;
  const range = rangeAllowed ? req.headers.get("range") : null;
  if (range) {
    const invalid = () => {
      headers.set("Content-Range", `bytes */${info.size}`);
      return new Response(null, { status: 416, headers });
    };
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2])) return invalid();
    start = match[1] ? Number(match[1]) : Math.max(0, info.size - Number(match[2]));
    end = match[1] && match[2] ? Math.min(end, Number(match[2])) : end;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= info.size) return invalid();
    headers.set("Content-Range", `bytes ${start}-${end}/${info.size}`);
  }
  headers.set("Content-Length", String(Math.max(0, end - start + 1)));
  const object = info.size ? await storage.get(attachmentStorageKey(file), { start, end }) : null;
  if (info.size > 0 && !object) throw new AppError("附件文件不存在", 404);
  if (req.signal.aborted) throw new AppError("请求已取消", 499);
  return new Response(object?.body ?? null, { status: range ? 206 : 200, headers });
}

export async function handleNode(req: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  try {
    const path = (await context.params).path; const route = path.join("/"); const method = req.method;
    if (method !== "GET") {
      const origin = req.headers.get("origin");
      if (origin && new URL(origin).host !== req.headers.get("host")) throw new AppError("请求来源不受信任", 403);
      if (req.headers.get("sec-fetch-site") === "cross-site") throw new AppError("请求来源不受信任", 403);
    }
    const token = req.cookies.get(COOKIE)?.value;
    if (route === "site-settings" && method === "GET") return json(await getSiteSettingsAsync());
    if (route === "public/sites" && method === "GET") return json(await getPublicVaultAsync());
    if (path[0] === "public" && path[1] === "sites" && path.length === 4 && path[3] === "access" && method === "POST") {
      const { password } = z.object({ password: z.string().min(1, "请输入访问密码").max(SITE_ACCESS_PASSWORD_MAX_LENGTH) }).strict().parse(await body(req));
      return json(await unlockPublicSite(recordId(path[2]), password));
    }
    if (path[0] === "share" && path.length === 2 && method === "GET") {
      if (!/^\d{6}$/.test(path[1])) throw new AppError("分享链接不存在", 404);
      const password = req.nextUrl.searchParams.get("p") ?? undefined;
      const cookieValue = req.cookies.get(shareCookieName(path[1]))?.value ?? null;
      const view = await resolveShareView(path[1], cookieValue, password);
      const response = json(view);
      if (password && view.state === "ok") {
        try {
          const { accessPassword } = await verifyShareLink(path[1], password);
          response.cookies.set(shareCookieName(path[1]), accessPassword, { httpOnly: true, sameSite: "strict", secure: process.env.COOKIE_SECURE === "true" || req.nextUrl.protocol === "https:", maxAge: 12 * 60 * 60, path: "/" });
        } catch {}
      }
      return response;
    }
    if (path[0] === "share" && path.length === 3 && path[2] === "verify" && method === "POST") {
      if (!/^\d{6}$/.test(path[1])) throw new AppError("分享链接不存在", 404);
      const { password } = z.object({ password: z.string().min(1, "请输入访问密码").max(NOTE_PASSWORD_MAX_LENGTH) }).strict().parse(await body(req));
      const result = await verifyShareLink(path[1], password);
      const response = json({ ok: true });
      response.cookies.set(shareCookieName(path[1]), result.accessPassword, { httpOnly: true, sameSite: "strict", secure: process.env.COOKIE_SECURE === "true" || req.nextUrl.protocol === "https:", maxAge: 12 * 60 * 60, path: "/" });
      return response;
    }
    if (path[0] === "share" && path.length === 3 && path[2] === "visit" && method === "POST") {
      if (!/^\d{6}$/.test(path[1])) throw new AppError("分享链接不存在", 404);
      const { linkId } = z.object({ linkId: z.number().int().positive() }).strict().parse(await body(req));
      const cookie = req.cookies.get(shareCookieName(path[1]))?.value ?? null;
      const recorded = await recordShareVisit(path[1], linkId, cookie, shareVisitorIp(req.headers, false));
      return new Response(null, { status: recorded ? 204 : 404 });
    }
    if (path[0] === "share" && path.length === 4 && path[2] === "attachments" && method === "GET") {
      if (!/^\d{6}$/.test(path[1])) throw new AppError("分享链接不存在", 404);
      const file = await readShareAttachment(path[1], req.cookies.get(shareCookieName(path[1]))?.value ?? null, recordId(path[3]));
      return await serveAttachment(req, file, "note");
    }
    if (route === "session" && method === "GET") {
      const session = await sessionForAsync(token, false);
      const [siteSettings, isInitialized, currentUser] = await Promise.all([
        getSiteSettingsAsync(), initializedAsync(), session ? getUserAsync(session.userId) : Promise.resolve(null),
      ]);
      return json({ initialized: isInitialized, authenticated: !!session, registrationOpen: siteSettings.registrationOpen,
        registrationEmailVerificationEnabled: siteSettings.registrationOpen && registrationEmailVerificationEnabled(),
        user: currentUser ? userProfile(currentUser) : null });
    }
    if (route === "auth/register/email-code" && method === "POST") return json(await sendRegistrationEmailCodeAsync(registrationEmailCodeInput.parse(await body(req)).email));
    if (["auth/setup", "auth/register", "auth/login"].includes(route) && method === "POST") {
      const input = await body(req);
      const parsed = route === "auth/login" ? loginInput.parse(input) : null;
      const newToken = parsed ? await login(parsed.username, parsed.password, parsed.code, req.cookies.get(DEVICE_COOKIE)?.value ?? undefined) : await register(registerInput.parse(input), route === "auth/setup");
      await lockSessionAsync(token);
      const response = json({ ok: true });
      if (parsed) {
        const session = await sessionForAsync(newToken);
        const current = session ? await getUserAsync(session.userId) : null;
        const deviceOptions = { httpOnly: true, sameSite: "strict" as const, secure: process.env.COOKIE_SECURE === "true" || req.nextUrl.protocol === "https:", maxAge: Math.round(DEVICE_TTL / 1000), path: "/" };
        if (current?.totpSecret) response.cookies.set(DEVICE_COOKIE, await makeDeviceToken(current.id, deviceSecret(current)), deviceOptions);
        else response.cookies.delete(DEVICE_COOKIE);
      } else {
        response.cookies.delete(DEVICE_COOKIE);
      }
      response.cookies.set(COOKIE, newToken, { httpOnly: true, sameSite: "strict", secure: process.env.COOKIE_SECURE === "true" || req.nextUrl.protocol === "https:", maxAge: 12 * 60 * 60, path: "/" });
      return response;
    }
    if (route === "auth/logout" && method === "POST") {
      await lockSessionAsync(token); const response = json({ ok: true }); response.cookies.delete(COOKIE); response.cookies.delete(DEVICE_COOKIE); return response;
    }
    if (route === "auth/lock" && method === "POST") {
      await lockSessionAsync(token); const response = json({ ok: true }); response.cookies.delete(COOKIE); return response;
    }
    if (path[0] === "sync" && path.length === 2) {
      const sync = await syncDeps();
      const systemVersion = req.headers.get(SYNC_SYSTEM_VERSION_HEADER);
      if (path[1] === "handshake" && method === "GET") return json(await sync.handshake(sync.deps, req.headers.get("authorization"), systemVersion));
      if (path[1] === "users" && method === "GET") return json(await sync.targetUsers(sync.deps, req.headers.get("authorization"), systemVersion));
      if (path[1] === "present" && method === "GET") return json(await sync.present(sync.deps, req.headers.get("authorization"), req.nextUrl.searchParams, systemVersion));
      if (path[1] === "ingest" && method === "POST") return json(await sync.ingest(sync.deps, req.headers.get("authorization"), await syncBody(req), systemVersion));
    }
    const session = await sessionForAsync(token);
    if (!session) throw new AppError("空间已锁定，请重新登录", 401);
    const userId = session.userId;
    if (path[0] === "notes") {
      requireNotesAccess(userId);
      const search = z.string().trim().max(200).optional();
      const instant = z.coerce.number<string>().int().nonnegative().max(8640000000000000);
      const archivedFilter = z.literal("1").optional().transform((value) => value === "1");
      if (route === "notes" && method === "GET") {
        const query = z.object({ q: search, from: instant.optional(), to: instant.optional(), archived: archivedFilter, cursor: z.string().max(1300).optional(), sort: z.enum(["updated", "created", "title", "weigh"]).default("updated") })
          .parse(Object.fromEntries(req.nextUrl.searchParams));
        return json(listNotes(userId, query, session));
      }
      if (route === "notes/calendar" && method === "GET") {
        const { edges, q, archived } = z.object({ edges: z.string().max(560).transform((value) => value.split(",")).pipe(z.array(instant).min(2).max(32)), q: search, archived: archivedFilter })
          .parse(Object.fromEntries(req.nextUrl.searchParams));
        if (edges.some((edge, index) => index > 0 && (edge <= edges[index - 1] || edge - edges[index - 1] > 3 * 86400000))) throw new AppError("日期范围无效");
        return json({ active: noteCalendar(userId, edges, q, archived, session) });
      }
      const authorizeNotes = () => { assertActiveSession(session); requireNotesAccess(userId); };
      if (route === "notes/order" && method === "PUT") {
        const { ids } = z.strictObject({ ids: z.array(z.number().int().positive()).min(1).max(NOTES_PAGE_SIZE).refine((ids) => new Set(ids).size === ids.length, "笔记排序无效") }).parse(await body(req));
        authorizeNotes();
        return json(reorderNotes(userId, ids, session));
      }
      if (path.length === 3 && path[2] === "unlock" && method === "POST") {
        const { password } = z.strictObject({ password: z.string().min(1, "请输入访问密码").max(NOTE_PASSWORD_MAX_LENGTH) }).parse(await body(req));
        authorizeNotes();
        const id = recordId(path[1]);
        await unlockNote(session, id, password, authorizeNotes);
        await persistSessionStateAsync(session);
        return json(getNote(userId, id, session, true));
      }
      if (path.length === 3 && path[2] === "access" && method === "PATCH") {
        const input = noteAccessInput.parse(await body(req));
        authorizeNotes();
        const result = await updateNoteAccess(session, recordId(path[1]), input, authorizeNotes);
        await persistSessionStateAsync(session);
        return json(result);
      }
      if (path.length === 3 && path[2] === "lock" && method === "POST") {
        const contentLength = req.headers.get("content-length");
        const hasPayload = contentLength !== "0" && (Number(contentLength) > 0 || req.headers.has("transfer-encoding") || req.headers.has("content-type"));
        const { accessHint } = hasPayload ? z.strictObject({ accessHint: accessHintInput.optional() }).parse(await body(req)) : {};
        authorizeNotes();
        const result = relockNote(session, recordId(path[1]), accessHint);
        await persistSessionStateAsync(session);
        return json(result);
      }
      if (path.length === 2 && method === "PATCH") {
        const change = z.union([
          z.strictObject({ pinned: z.boolean() }),
          z.strictObject({ archived: z.boolean() }),
          z.strictObject({ weigh: z.number().int() }),
        ]).parse(await body(req));
        authorizeNotes();
        return json(organizeNote(userId, recordId(path[1]), change, session));
      }
      if ((route === "notes" && method === "POST") || (path.length === 2 && method === "PUT")) {
        const noteId = path.length === 2 ? recordId(path[1]) : undefined;
        const { withNoteUpload } = await import("@/server/note-upload");
        const result = await withNoteUpload(req, userId, noteBodyBudget(userId, noteId, session), (payload) => saveNote(session, payload, noteId));
        await persistSessionStateAsync(session);
        return json(result, noteId === undefined ? 201 : 200);
      }
      if (path.length === 2 && method === "GET") return json(getNote(userId, recordId(path[1]), session));
      if (path.length === 2 && method === "DELETE") return json(await deleteNoteAsync(userId, recordId(path[1]), session));
      if (path.length === 3 && path[2] === "shares" && method === "GET") {
        authorizeNotes();
        return json(await listNoteLinks(userId, recordId(path[1])));
      }
      if (path.length === 3 && path[2] === "shares" && method === "POST") {
        authorizeNotes();
        const input = z.object({ expiresAt: instant.nullable().optional(), accessPassword: z.string().max(NOTE_PASSWORD_MAX_LENGTH).nullable().optional() }).strict().parse(await body(req));
        return json(await createNoteLink(userId, recordId(path[1]), input), 201);
      }
      if (path.length === 4 && path[2] === "shares" && method === "DELETE") {
        authorizeNotes();
        return json(await deleteNoteLink(userId, recordId(path[1]), recordId(path[3])));
      }
      if (path.length === 4 && path[2] === "attachments" && method === "GET") {
        const file = getNoteAttachment(userId, recordId(path[1]), recordId(path[3]), session);
        return await serveAttachment(req, file, "note");
      }
    }
    if (route === "memo") {
      if (method === "GET") return json(getMemo(userId));
      if (method === "PUT") {
        const form = await memoForm(req);
        return json(await saveMemo(userId, form, () => {
          assertActiveSession(session);
        }));
      }
      if (method === "DELETE") {
        const { revision } = z.object({ revision: z.number().int().nonnegative() }).strict().parse(await body(req));
        return json(await deleteMemoAsync(userId, revision));
      }
    }
    if (path[0] === "memo" && path[1] === "attachments" && path.length === 3 && method === "GET") {
      return await serveAttachment(req, getMemoAttachment(userId, recordId(path[2])), "memo");
    }
    if (path[0] === "admin") {
      requireAdmin(userId);
      if (path[1] === "notes") {
        if (path.length === 3 && method === "GET") return json(getAdminNote(userId, recordId(path[2])));
        if (path.length === 3 && method === "DELETE") {
          assertActiveSession(session);
          return json(await deleteAdminNote(userId, recordId(path[2]), () => assertActiveSession(session)));
        }
        if (path.length === 4 && path[3] === "archive" && method === "PATCH") {
          const { archived } = adminNoteArchiveInput.parse(await body(req));
          assertActiveSession(session);
          return json(archiveAdminNote(userId, recordId(path[2]), archived));
        }
        if (path.length === 4 && path[3] === "shares" && method === "GET") return json(await adminListNoteLinks(recordId(path[2])));
        if (path.length === 6 && path[3] === "shares" && path[5] === "visitors" && method === "GET") {
          const page = z.coerce.number().int().min(1).max(1000000).parse(req.nextUrl.searchParams.get("page") ?? "1");
          return json(await adminListNoteLinkVisitors(recordId(path[2]), recordId(path[4]), page));
        }
        if (path.length === 5 && path[3] === "shares" && method === "DELETE") {
          assertActiveSession(session);
          return json(await adminDeleteNoteLink(recordId(path[2]), recordId(path[4])));
        }
        if (path.length === 5 && path[3] === "shares" && method === "PATCH") {
          assertActiveSession(session);
          return json(await adminClearNoteLinkPassword(recordId(path[2]), recordId(path[4])));
        }
        if (path.length === 4 && path[3] === "access" && method === "PATCH") {
          const input = adminNoteAccessInput.parse(await body(req));
          return json(await updateAdminNoteAccess(userId, recordId(path[2]), input, () => assertActiveSession(session)));
        }
        if (path.length === 5 && path[3] === "attachments" && method === "GET") {
          return await serveAttachment(req, getAdminNoteAttachment(userId, recordId(path[2]), recordId(path[4])), "note");
        }
      }
      if (path.length === 3 && path[1] === "sites") {
        const id = recordId(path[2]);
        if (method === "GET") return json(getAdminSite(userId, id));
        if (method === "PUT") { const input = adminSiteInput.parse(await body(req)); assertActiveSession(session); return json(updateAdminSite(userId, id, input, await storedSiteAccessPassword(input.accessPassword))); }
        if (method === "DELETE") return json(deleteAdminSite(userId, id));
      }
      if (path.length === 3 && path[1] === "users" && method === "PUT") {
        return json(await updateAdminUser(userId, recordId(path[2]), adminUserInput.parse(await body(req)), () => assertActiveSession(session)));
      }
      if (path.length === 4 && path[1] === "users" && path[3] === "status" && method === "PUT") {
        const input = adminUserStatusInput.parse(await body(req));
        return json(setUserStatus(userId, recordId(path[2]), input.status));
      }
      if (path.length === 2 && method === "GET") {
        const section = z.enum(adminSections).parse(path[1]);
        const query = z.object({
          q: z.string().max(200).default(""), page: z.coerce.number().int().min(1).max(1000000).default(1),
          archive: adminNoteArchiveFilter.optional(), sort: adminNoteSortField.optional(), direction: adminNoteSortDirection.optional(),
        })
          .parse(Object.fromEntries(req.nextUrl.searchParams));
        return json(listAdmin(userId, section, query));
      }
      if (path.length === 4 && path[1] === "users" && path[3] === "storage-quota" && method === "PUT") {
        const { storageQuotaMb } = adminStorageQuotaInput.parse(await body(req));
        assertActiveSession(session);
        return json(setStorageQuota(userId, recordId(path[2]), storageQuotaMb));
      }
      if (path.length === 4 && path[1] === "users" && path[3] === "notes-access" && method === "PUT") {
        const { notesAccess } = z.object({ notesAccess: z.enum(["disabled", "enabled"]) }).strict().parse(await body(req));
        assertActiveSession(session);
        return json(setNotesAccess(userId, recordId(path[2]), notesAccess));
      }
      if (path.length === 4 && path[1] === "users" && path[3] === "certificate-access" && method === "PUT") {
        const input = z.object({ certificateAccess: z.enum(["disabled", "enabled"]) }).strict().parse(await body(req));
        return json(setCertificateAccess(userId, recordId(path[2]), input.certificateAccess));
      }
      if (path[1] === "import" && path[2] === "users" && path.length === 3 && method === "GET") return json(listImportUsers(userId));
      if (path[1] === "import" && path[2] === "bitwarden" && path.length === 3 && method === "POST") {
        assertActiveSession(session);
        const input = bitwardenImportRequest.parse(await importBody(req));
        const [{ runBitwardenImport }, { unwrapPasswordKeyAsync }] = await Promise.all([import("@/server/bitwarden-import"), import("@/server/password-reset-key-async")]);
        const result = await runBitwardenImport(input, { user: async (id) => getUser(id) ?? null, accountKey: unwrapPasswordKeyAsync, save: async (ownerId, key, sites) => importBitwardenSites(ownerId, key, sites) });
        if (!result.ok) throw new AppError(result.message, result.status, result.code);
        return json(result.body, result.status);
      }
      if (path[1] === "export" && path[2] === "bitwarden" && path.length === 3 && method === "POST") {
        assertActiveSession(session);
        const input = bitwardenExportRequest.parse(await body(req));
        const [{ runBitwardenExport }, { unwrapPasswordKeyAsync }] = await Promise.all([import("@/server/bitwarden-export"), import("@/server/password-reset-key-async")]);
        const result = await runBitwardenExport(input.userId, { user: async (id) => getUser(id) ?? null, accountKey: unwrapPasswordKeyAsync, needsKey: async (ownerId) => bitwardenExportNeedsKey(ownerId), read: async (ownerId, key) => readBitwardenExportSites(ownerId, key) });
        if (!result.ok) throw new AppError(result.message, result.status, result.code);
        return new NextResponse(serializeBitwardenExport(result.body), { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store, private", Pragma: "no-cache", "Content-Disposition": "attachment; filename=\"bitwarden_export.json\"", "X-Export-Count": String(result.count) } });
      }
      if (path[1] === "sync" && path.length === 3) {
        const sync = await syncDeps();
        if (path[2] === "key" && method === "GET") return json(await sync.syncKeyStatus(sync.deps));
        if (path[2] === "key" && method === "POST") {
          const { action } = z.object({ action: z.enum(["generate", "rotate"]) }).strict().parse(await body(req));
          return json(await sync.issueSyncKey(sync.deps, action));
        }
        if (path[2] === "key" && method === "DELETE") return json(await sync.revokeSyncKey(sync.deps));
        if (path[2] === "catalog" && method === "GET") {
          const section = z.union([z.literal("all"), z.literal("self"), z.literal("first"), z.coerce.number().int().positive()]).optional().parse(req.nextUrl.searchParams.get("section"));
          const ownerId = section === "all" ? 0 : section === "self" || section === undefined ? userId : section;
          const target = req.nextUrl.searchParams.get("targetUserId");
          const targetUserId = target ? z.coerce.number().int().positive().parse(target) : null;
          return json(await sync.catalogOwners(sync.deps, userId, ownerId, session.key, req.nextUrl.searchParams.get("target"), targetUserId));
        }
        if (path[2] === "connect" && method === "POST") return json(await sync.connectTarget(sync.deps, await body(req)));
        if (path[2] === "push" && method === "POST") return json(await sync.pushItem(sync.deps, userId, session.key, await body(req)));
      }
    }
    if (route === "mail-settings") {
      if (getUser(userId)?.role !== "admin") throw new AppError("仅管理员可以管理邮件服务器", 403);
      if (method === "GET") { const { getMailSettingsAsync } = await import("@/server/mail-settings-async"); return json(await getMailSettingsAsync()); }
      if (method === "PUT") { const { saveMailSettingsAsync } = await import("@/server/mail-settings-async"); return json(await saveMailSettingsAsync(mailSettingsInput.parse(await body(req)))); }
    }
    if (route === "certificates" && method === "POST") return json({ id: saveCertificate(certificateInput.parse(await body(req)), userId) }, 201);
    if (path[0] === "certificates" && path.length === 3 && path[2] === "check" && method === "POST") {
      if (isCloudflareTarget()) return json({ error: cloudflareCertificateChecksDisabled }, 501);
      const { monitorCertificate } = await import("@/server/monitor");
      return json(await monitorCertificate(recordId(path[1]), userId));
    }
    if (path[0] === "certificates" && path.length === 2) {
      const id = recordId(path[1]); requireCertificate(id, userId);
      if (method === "PUT") return json({ id: saveCertificate(certificateInput.parse(await body(req)), userId, id) });
      if (method === "DELETE") { db().delete(certificates).where(and(eq(certificates.id, id), eq(certificates.userId, userId))).run(); return json({ ok: true }); }
    }
    if (route === "two-factor/setup" && method === "POST") {
      const { password } = reauthInput.parse(await body(req)); const result = await startTwoFactor(session, password);
      const { toDataURL } = await import("qrcode");
      return json({ ...result, qrCode: await toDataURL(result.uri, { width: 220, margin: 2, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#00000000" } }) });
    }
    if (route === "two-factor/setup" && method === "DELETE") { await cancelTwoFactorSetupAsync(session); return json({ ok: true }); }
    if (route === "two-factor/confirm" && method === "POST") return json(await enableTwoFactorAsync(session, confirmTwoFactorInput.parse(await body(req)).code));
    if (["two-factor/disable", "two-factor/recovery"].includes(route) && method === "POST") {
      const { password, code } = manageTwoFactorInput.parse(await body(req));
      const result = await manageTwoFactor(session, password, code, route === "two-factor/disable");
      const response = json(result);
      if (route === "two-factor/disable") response.cookies.delete(DEVICE_COOKIE);
      return response;
    }
    if (route === "site-settings" && method === "PUT") {
      if (getUser(userId)?.role !== "admin") throw new AppError("仅管理员可以修改网站设置", 403);
      return json(await saveSiteSettingsAsync(siteSettingsInput.parse(await body(req))));
    }
    if (route === "profile" && method === "PUT") return json(await updateProfileAsync(userId, profileInput.parse(await body(req))));
    if (route === "profile/password" && method === "PUT") {
      const input = changePasswordInput.parse(await body(req));
      return json(await changePassword(session, input.currentPassword, input.password));
    }
    if (route === "profile/account" && method === "GET") return json(await accountEmailVerificationStatusAsync(userId));
    if (route === "profile/account/email-code" && method === "POST") return json(await sendAccountEmailCodeAsync(session, accountEmailCodeInput.parse(await body(req)).email));
    if (route === "profile/account" && method === "PUT") return json(await updateAccountInfoAsync(userId, accountInfoInput.parse(await body(req))));
    if (route === "profile/preferences" && method === "PUT") return json(updatePreferences(userId, preferencesInput.parse(await body(req))));
    if (route === "vault" && method === "GET") return json(await getVaultAsync(userId));
    if (route === "export" && method === "GET") {
      const response = json(exportVault(userId));
      response.headers.set("Content-Disposition", `attachment; filename="mist-backup-${new Date().toISOString().slice(0, 10)}.json"`);
      return response;
    }
    if (route === "categories" && method === "POST") {
      return json({ id: saveCategory(categoryInput.parse(await body(req)), userId) }, 201);
    }
    if (route === "categories/order" && method === "PUT") return json(reorderCategories(categoryOrderInput.parse(await body(req)).categories, userId));
    if (path[0] === "categories" && path.length === 2) {
      const id = recordId(path[1]);
      if (method === "PUT") return json({ id: saveCategory(categoryInput.parse(await body(req)), userId, id) });
      if (method === "DELETE") { deleteCategory(id, userId); return json({ ok: true }); }
    }
    if (route === "sites" && method === "POST") { const input = siteInput.parse(await body(req)); return json({ id: saveSite(input, session.key, userId, undefined, await storedSiteAccessPassword(input.accessPassword)) }, 201); }
    if (path[0] === "sites" && path.length === 3 && path[2] === "totp" && method === "POST") {
      return json(revealSiteTotp(recordId(path[1]), session.key, userId));
    }
    if (path[0] === "sites" && path.length === 3 && path[2] === "login" && method === "POST") {
      return json(revealSiteLogin(recordId(path[1]), session.key, userId));
    }
    if (path[0] === "sites" && path.length === 3 && path[2] === "archive" && method === "PUT") {
      const { archived } = z.object({ archived: z.boolean() }).strict().parse(await body(req));
      return json(setSiteArchived(recordId(path[1]), archived, userId));
    }
    if (path[0] === "sites" && path.length === 3 && path[2] === "pin" && method === "PUT") {
      const { pinned } = z.object({ pinned: z.boolean() }).parse(await body(req));
      return json(setSitePinned(recordId(path[1]), pinned, userId));
    }
    if (path[0] === "sites" && path.length === 3 && path[2] === "access" && method === "POST") {
      const { password } = z.object({ password: z.string().min(1, "请输入访问密码").max(SITE_ACCESS_PASSWORD_MAX_LENGTH) }).strict().parse(await body(req));
      return json(await unlockOwnSite(recordId(path[1]), userId, password));
    }
    if (path[0] === "sites" && path.length === 3 && path[2] === "clicks") {
      const id = recordId(path[1]);
      if (method === "GET") return json(getSiteClicks(id, userId));
      if (method === "POST") {
        const { url } = z.object({ url: httpUrl }).parse(await body(req));
        return json(recordSiteClick(id, url, userId));
      }
    }
    if (path[0] === "sites" && path.length === 2) {
      const id = recordId(path[1]); requireSite(id, userId);
      if (method === "PUT") { const input = siteInput.parse(await body(req)); return json({ id: saveSite(input, session.key, userId, id, await storedSiteAccessPassword(input.accessPassword)) }); }
      if (method === "DELETE") { db().delete(sites).where(and(eq(sites.id, id), eq(sites.userId, userId))).run(); return json({ ok: true }); }
    }
    if (route === "credentials" && method === "POST") return json({ id: saveCredential(credentialInput.parse(await body(req)), session.key, userId) }, 201);
    if (path[0] === "credentials" && path.length >= 2) {
      const id = recordId(path[1]); requireCredential(id, userId);
      if (path.length === 3 && path[2] === "reveal" && method === "POST") {
        const input = await body(req);
        if (input.kind !== "password") throw new AppError("操作无效");
        return json(revealCredential(id, session.key, userId, input.kind));
      }
      if (path.length === 2 && method === "PUT") return json({ id: saveCredential(credentialInput.parse(await body(req)), session.key, userId, id) });
      if (path.length === 2 && method === "DELETE") { db().delete(credentials).where(and(eq(credentials.id, id), eq(credentials.userId, userId))).run(); return json({ ok: true }); }
    }
    return json({ error: "接口不存在" }, 404);
  } catch (error) {
    if (error instanceof ZodError) return json({ error: error.issues[0]?.message || "请检查填写内容" }, 400);
    if (error instanceof AppError || error instanceof TransportError) return json({ error: error.message, ...(error.code ? { code: error.code } : {}) }, error.status);
    // Do not log request bodies or decrypted values.
    console.error("Mist API failure:", error);
    return json(failureDetail(error), 500);
  }
}
export { handleNode as GET, handleNode as POST, handleNode as PUT, handleNode as PATCH, handleNode as DELETE };







