import { NextRequest, NextResponse } from "next/server";
import { failureDetail } from "@/server/app-error";
import { z, ZodError } from "zod";
import { cloudflareEnv } from "@/server/cloudflare/context";
import { AppError, COOKIE, initialized, getUser, userProfile, sessionFor, register, login, lockSession, requireAdmin, requireNotesAccess, assertActiveSession, updateProfile, updateAccount, updatePreferences, persistSession, changePassword, startTwoFactor, confirmTwoFactor, manageTwoFactor, unwrapAccountKey } from "@/server/cloudflare/auth";
import { DEVICE_COOKIE, DEVICE_TTL, deviceSecret, makeDeviceToken } from "@/server/cloudflare/device-trust";
import { BITWARDEN_IMPORT_MAX_BYTES, bitwardenImportRequest } from "@/lib/bitwarden-import";
import { bitwardenExportRequest, serializeBitwardenExport } from "@/lib/bitwarden-export";
import { SYNC_BODY_MAX_BYTES, SYNC_SYSTEM_VERSION_HEADER } from "@/lib/sync";
import * as repository from "@/server/cloudflare/repository";
import * as cloudNotes from "@/server/cloudflare/notes";
import * as cloudMemo from "@/server/cloudflare/memo";
import * as cloudAdmin from "@/server/cloudflare/admin";
import { getSiteSettingsRuntime, saveSiteSettingsRuntime } from "@/server/site-settings-runtime";
import { cloudflareStorage as getObjectStorage } from "@/server/cloudflare/context";
import { newStorageKey } from "@/server/storage/keys";
import { cloudflareDatabase } from "@/server/cloudflare/db";
import { cloudflareCertificateChecksDisabled } from "@/server/monitor-plan";
import { isCloudflareTarget } from "@/server/runtime";
import { registerInput, loginInput, profileInput, accountInfoInput, preferencesInput, changePasswordInput, reauthInput, confirmTwoFactorInput, manageTwoFactorInput } from "@/lib/account";
import { siteInput, categoryInput, categoryOrderInput, credentialInput, httpUrl, certificateInput } from "@/lib/validation";
import { SITE_ACCESS_PASSWORD_MAX_LENGTH } from "@/lib/sites";
import { storedSiteAccessPassword, unlockOwnSite, unlockPublicSite } from "@/server/cloudflare/site-access";
import { siteSettingsInput } from "@/lib/site-settings";
import { NOTE_PASSWORD_MAX_LENGTH, NOTES_PAGE_SIZE } from "@/lib/notes";
import { CLOUDFLARE_ATTACHMENT_FILE_SIZE } from "@/lib/private-attachments";
import { adminSections, adminSiteInput, adminStorageQuotaInput, adminUserInput, adminUserStatusInput, adminNoteAccessInput, adminNoteArchiveFilter, adminNoteArchiveInput, adminNoteSortDirection, adminNoteSortField } from "@/lib/admin";
import { adminClearNoteLinkPassword, adminDeleteNoteLink, adminListNoteLinks, adminListNoteLinkVisitors, createNoteLink, deleteNoteLink, listNoteLinks, readShareAttachment, recordShareVisit, resolveShareView, shareCookieName, verifyShareLink } from "@/server/note-links";
import { shareVisitorIp } from "@/server/share-visitor-ip";

export const dynamic = "force-dynamic";
type RouteContext = { params: Promise<{ path: string[] }> };
const noteAccessInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("protect"), accessPassword: z.string().max(NOTE_PASSWORD_MAX_LENGTH), accessHint: z.string().trim().max(60).optional() }),
  z.object({ action: z.literal("change"), accessPassword: z.string().max(NOTE_PASSWORD_MAX_LENGTH) }),
  z.object({ action: z.literal("remove") }),
]);
function json(data: unknown, status = 200) { return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store, private", Pragma: "no-cache" } }); }
async function body(request: NextRequest) { if (!request.headers.get("content-type")?.includes("application/json")) throw new AppError("请使用 JSON 请求", 415); try { return await request.json(); } catch { throw new AppError("请求内容无效"); } }
async function importBody(request: NextRequest) {
  if (!request.headers.get("content-type")?.includes("application/json")) throw new AppError("请使用 JSON 请求", 415);
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > BITWARDEN_IMPORT_MAX_BYTES) throw new AppError("导入文件过大", 413);
  const text = await request.text();
  if (text.length > BITWARDEN_IMPORT_MAX_BYTES) throw new AppError("导入文件过大", 413);
  try { return JSON.parse(text); } catch { throw new AppError("请求内容无效"); }
}
function id(value: string) { const number = Number(value); if (!Number.isSafeInteger(number) || number <= 0) throw new AppError("记录不存在", 404); return number; }
function checkOrigin(request: NextRequest) { if (request.method === "GET") return; const origin = request.headers.get("origin"); if (origin && new URL(origin).host !== request.headers.get("host")) throw new AppError("请求来源不受信任", 403); if (request.headers.get("sec-fetch-site") === "cross-site") throw new AppError("请求来源不受信任", 403); }
function cookieOptions(request: NextRequest) { return { httpOnly: true as const, sameSite: "strict" as const, secure: process.env.COOKIE_SECURE === "true" || request.nextUrl.protocol === "https:", maxAge: 12 * 60 * 60, path: "/" }; }
async function syncDeps() {
  const sync = await import("@/server/sync-transfer");
  return { ...sync, deps: { database: await cloudflareDatabase(), storage: await getObjectStorage(), accountKey: unwrapAccountKey } };
}
async function attachmentResponse(request: NextRequest, file: Record<string, unknown>) { const key = String(file.storage_key ?? file.data); const storage = await getObjectStorage(); const info = await storage.head(key); if (!info) throw new AppError("附件文件不存在", 404); const headers = new Headers({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Type": String(file.type ?? info.contentType), "Accept-Ranges": "bytes" }); const range = request.headers.get("range"); let start = 0; let end = info.size - 1; if (range) { const match = /^bytes=(\d*)-(\d*)$/.exec(range); if (!match) throw new AppError("Range 请求无效", 416); if (match[1]) start = Number(match[1]); if (match[2]) end = Number(match[2]); if (!match[1] && match[2]) { start = Math.max(0, info.size - Number(match[2])); } if (start > end || start >= info.size) throw new AppError("Range 请求无效", 416); end = Math.min(end, info.size - 1); headers.set("Content-Range", `bytes ${start}-${end}/${info.size}`); } headers.set("Content-Length", String(end - start + 1)); const object = await storage.get(key, range ? { start, end } : undefined); return new Response(object?.body ?? null, { status: range ? 206 : 200, headers }); }
async function noteForm(request: NextRequest, userId: number) { const form = await request.formData(); const manifest = JSON.parse(String(form.get("manifest"))); const bodyFile = form.get("body"); if (!bodyFile || typeof bodyFile === "string") throw new AppError("笔记表单无效"); const bodyText = new TextDecoder().decode(await bodyFile.arrayBuffer()); const storage = await getObjectStorage(); const files: Array<{ name: string; type: string; size: number; key: string }> = []; const written: string[] = []; try { for (const item of manifest.items ?? []) { if (item.kind === "file") { const file = form.get(item.key); if (!file || typeof file === "string") throw new AppError("附件内容无效"); const bytes = new Uint8Array(await file.arrayBuffer()); if (bytes.byteLength > CLOUDFLARE_ATTACHMENT_FILE_SIZE) throw new AppError(`“${file.name}”超过单个附件 20MB 的限制`, 413); const key = newStorageKey(); await storage.put({ key, body: bytes, contentType: file.type || "application/octet-stream", size: bytes.byteLength }); written.push(key); files.push({ name: file.name, type: file.type || "application/octet-stream", size: bytes.byteLength, key }); } else { const source = await (await cloudflareDatabase()).first<Record<string, unknown>>(item.kind === "memo" ? "SELECT * FROM attachments WHERE id=? AND user_id=? AND scope='memo'" : "SELECT * FROM attachments WHERE id=? AND user_id=? AND scope='note'", [item.id, userId]); if (!source) throw new AppError("附件不存在", 404); files.push({ name: String(source.name), type: String(source.type), size: Number(source.size), key: String(source.storage_key ?? source.data) }); } } return { form, manifest, body: bodyText, files, written, storage }; } catch (error) { await Promise.all(written.map((key) => storage.delete(key).catch(() => {}))); throw error; } }

export async function handleCloudflare(request: NextRequest, context: RouteContext) {
  try {
    if (!isCloudflareTarget() && process.env.MIST_DEPLOY_TARGET !== "cloudflare") throw new AppError("Cloudflare handler cannot run on Node", 500);
    await cloudflareEnv(); checkOrigin(request);
    const path = (await context.params).path; const route = path.join("/"); const method = request.method; const token = request.cookies.get(COOKIE)?.value;
    if (route === "site-settings" && method === "GET") return json(await getSiteSettingsRuntime());
    if (route === "public/sites" && method === "GET") return json(await repository.getPublicVault());
    if (path[0] === "public" && path[1] === "sites" && path.length === 4 && path[3] === "access" && method === "POST") { const { password } = z.object({ password: z.string().min(1, "请输入访问密码").max(SITE_ACCESS_PASSWORD_MAX_LENGTH) }).strict().parse(await body(request)); return json(await unlockPublicSite(id(path[2]), password)); }
    if (path[0] === "share" && path.length === 2 && method === "GET") { if (!/^\d{6}$/.test(path[1])) throw new AppError("分享链接不存在", 404); const password = request.nextUrl.searchParams.get("p") ?? undefined; const cookieValue = request.cookies.get(shareCookieName(path[1]))?.value ?? null; const view = await resolveShareView(path[1], cookieValue, password); const response = json(view); if (password && view.state === "ok") { try { const { accessPassword } = await verifyShareLink(path[1], password); response.cookies.set(shareCookieName(path[1]), accessPassword, cookieOptions(request)); } catch {} } return response; }
    if (path[0] === "share" && path.length === 3 && path[2] === "verify" && method === "POST") { if (!/^\d{6}$/.test(path[1])) throw new AppError("分享链接不存在", 404); const { password } = z.object({ password: z.string().min(1, "请输入访问密码").max(NOTE_PASSWORD_MAX_LENGTH) }).strict().parse(await body(request)); const result = await verifyShareLink(path[1], password); const response = json({ ok: true }); response.cookies.set(shareCookieName(path[1]), result.accessPassword, cookieOptions(request)); return response; }
    if (path[0] === "share" && path.length === 3 && path[2] === "visit" && method === "POST") {
      if (!/^\d{6}$/.test(path[1])) throw new AppError("分享链接不存在", 404);
      const { linkId } = z.object({ linkId: z.number().int().positive() }).strict().parse(await body(request));
      const cookie = request.cookies.get(shareCookieName(path[1]))?.value ?? null;
      const recorded = await recordShareVisit(path[1], linkId, cookie, shareVisitorIp(request.headers, true));
      return new Response(null, { status: recorded ? 204 : 404 });
    }
    if (path[0] === "share" && path.length === 4 && path[2] === "attachments" && method === "GET") { if (!/^\d{6}$/.test(path[1])) throw new AppError("分享链接不存在", 404); return attachmentResponse(request, await readShareAttachment(path[1], request.cookies.get(shareCookieName(path[1]))?.value ?? null, id(path[3]))); }
    if (route === "session" && method === "GET") { const session = await sessionFor(token, false); const settings = await getSiteSettingsRuntime(); const current = session ? await getUser(session.userId) : null; return json({ initialized: await initialized(), authenticated: !!session, registrationOpen: settings.registrationOpen, registrationEmailVerificationEnabled: false, user: current ? userProfile(current) : null }); }
    if (["auth/setup", "auth/register", "auth/login"].includes(route) && method === "POST") { const input = await body(request); let newToken: string; if (route === "auth/login") { const parsed = loginInput.parse(input); newToken = await login(parsed.username, parsed.password, parsed.code, request.cookies.get(DEVICE_COOKIE)?.value ?? undefined); } else { newToken = await register(registerInput.parse(input), route === "auth/setup"); } await lockSession(token); const response = json({ ok: true }); if (route === "auth/login") { const session = await sessionFor(newToken); const current = session ? await getUser(session.userId) : null; const deviceOptions = { ...cookieOptions(request), maxAge: Math.round(DEVICE_TTL / 1000) }; if (current?.totpSecret) response.cookies.set(DEVICE_COOKIE, await makeDeviceToken(current.id, deviceSecret(current)), deviceOptions); else response.cookies.delete(DEVICE_COOKIE); } else { response.cookies.delete(DEVICE_COOKIE); } response.cookies.set(COOKIE, newToken, cookieOptions(request)); return response; }
    if (route === "auth/logout" && method === "POST") { await lockSession(token); const response = json({ ok: true }); response.cookies.delete(COOKIE); response.cookies.delete(DEVICE_COOKIE); return response; }
    if (route === "auth/lock" && method === "POST") { await lockSession(token); const response = json({ ok: true }); response.cookies.delete(COOKIE); return response; }
    if (path[0] === "sync" && path.length === 2) {
      const length = Number(request.headers.get("content-length") || 0);
      if (length > SYNC_BODY_MAX_BYTES) throw new AppError("同步内容过大", 413, "SYNC_TOO_LARGE");
      const sync = await syncDeps();
      const systemVersion = request.headers.get(SYNC_SYSTEM_VERSION_HEADER);
      if (path[1] === "handshake" && method === "GET") return json(await sync.handshake(sync.deps, request.headers.get("authorization"), systemVersion));
      if (path[1] === "users" && method === "GET") return json(await sync.targetUsers(sync.deps, request.headers.get("authorization"), systemVersion));
      if (path[1] === "present" && method === "GET") return json(await sync.present(sync.deps, request.headers.get("authorization"), request.nextUrl.searchParams, systemVersion));
      if (path[1] === "ingest" && method === "POST") return json(await sync.ingest(sync.deps, request.headers.get("authorization"), await body(request), systemVersion));
    }
    const session = await sessionFor(token); if (!session) throw new AppError("空间已锁定，请重新登录", 401); const user = await assertActiveSession(session); const userId = user.id;
     if (route === "two-factor/setup" && method === "POST") { const result = await startTwoFactor(session, reauthInput.parse(await body(request)).password); const { toDataURL } = await import("qrcode"); return json({ ...result, qrCode: await toDataURL(result.uri, { width: 220, margin: 2, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#00000000" } }) }); }
     if (route === "two-factor/setup" && method === "DELETE") { delete session.pendingTwoFactor; await persistSession(session); return json({ ok: true }); }
     if (route === "two-factor/confirm" && method === "POST") return json(await confirmTwoFactor(session, confirmTwoFactorInput.parse(await body(request)).code));
     if ((route === "two-factor/disable" || route === "two-factor/recovery") && method === "POST") { const input = manageTwoFactorInput.parse(await body(request)); const result = await manageTwoFactor(session, input.password, input.code, route === "two-factor/disable"); const response = json(result); if (route === "two-factor/disable") response.cookies.delete(DEVICE_COOKIE); return response; }
    if (route === "profile" && method === "PUT") return json(await updateProfile(userId, profileInput.parse(await body(request))));
     if (route === "profile/password" && method === "PUT") { const input = changePasswordInput.parse(await body(request)); return json(await changePassword(session, input.currentPassword, input.password)); }
    if (route === "profile/account" && method === "GET") return json({ emailVerificationEnabled: false, retryAfter: 0 });
     if (route === "profile/account" && method === "PUT") return json(await updateAccount(userId, accountInfoInput.parse(await body(request))));
    if (route === "profile/preferences" && method === "PUT") return json(await updatePreferences(userId, preferencesInput.parse(await body(request))));
    if (route === "site-settings" && method === "PUT") { await requireAdmin(userId); return json(await saveSiteSettingsRuntime(siteSettingsInput.parse(await body(request)))); }
     if (path[0] === "admin") {
       await requireAdmin(userId);
       if (path.length === 2 && method === "GET") {
         const section = z.enum(adminSections).parse(path[1]);
         const query = z.object({
           q: z.string().max(200).optional(), page: z.coerce.number().int().min(1).default(1),
           archive: adminNoteArchiveFilter.optional(), sort: adminNoteSortField.optional(), direction: adminNoteSortDirection.optional(),
         }).parse(Object.fromEntries(request.nextUrl.searchParams));
         return json(await cloudAdmin.listAdmin(userId, section, query));
       }
       if (path.length === 3 && path[1] === "sites") { const siteId = id(path[2]); if (method === "GET") return json(await cloudAdmin.getAdminSite(userId, siteId)); if (method === "PUT") { const input = adminSiteInput.parse(await body(request)); return json(await cloudAdmin.updateAdminSite(userId, siteId, input, await storedSiteAccessPassword(input.accessPassword))); } if (method === "DELETE") return json(await cloudAdmin.deleteAdminSite(userId, siteId)); }
       if (path.length === 3 && path[1] === "notes" && method === "GET") return json(await cloudAdmin.getAdminNote(userId, id(path[2])));
       if (path.length === 3 && path[1] === "notes" && method === "DELETE") return json(await cloudAdmin.deleteAdminNote(userId, id(path[2])));
       if (path.length === 4 && path[1] === "notes" && path[3] === "archive" && method === "PATCH") {
         const { archived } = adminNoteArchiveInput.parse(await body(request));
         await assertActiveSession(session);
         return json(await cloudAdmin.archiveAdminNote(userId, id(path[2]), archived));
       }
       if (path.length === 4 && path[1] === "notes" && path[3] === "access" && method === "PATCH") return json(await cloudAdmin.updateAdminNoteAccess(userId, id(path[2]), adminNoteAccessInput.parse(await body(request))));
       if (path.length === 4 && path[1] === "notes" && path[3] === "shares" && method === "GET") return json(await adminListNoteLinks(id(path[2])));
       if (path.length === 6 && path[1] === "notes" && path[3] === "shares" && path[5] === "visitors" && method === "GET") {
         const page = z.coerce.number().int().min(1).max(1000000).parse(request.nextUrl.searchParams.get("page") ?? "1");
         return json(await adminListNoteLinkVisitors(id(path[2]), id(path[4]), page));
       }
       if (path.length === 5 && path[1] === "notes" && path[3] === "shares" && method === "DELETE") return json(await adminDeleteNoteLink(id(path[2]), id(path[4])));
       if (path.length === 5 && path[1] === "notes" && path[3] === "shares" && method === "PATCH") return json(await adminClearNoteLinkPassword(id(path[2]), id(path[4])));
       if (path.length === 5 && path[1] === "notes" && path[3] === "attachments" && method === "GET") return attachmentResponse(request, await cloudAdmin.getAdminNoteAttachment(userId, id(path[2]), id(path[4])));
       if (path.length === 3 && path[1] === "users" && method === "PUT") return json(await cloudAdmin.updateAdminUser(userId, id(path[2]), adminUserInput.parse(await body(request))));
       if (path.length === 4 && path[1] === "users" && path[3] === "status" && method === "PUT") return json(await cloudAdmin.setUserStatus(userId, id(path[2]), adminUserStatusInput.parse(await body(request)).status));
       if (path.length === 4 && path[1] === "users" && path[3] === "storage-quota" && method === "PUT") return json(await cloudAdmin.setStorageQuota(userId, id(path[2]), adminStorageQuotaInput.parse(await body(request)).storageQuotaMb));
       if (path.length === 4 && path[1] === "users" && path[3] === "notes-access" && method === "PUT") return json(await cloudAdmin.setNotesAccess(userId, id(path[2]), z.object({ notesAccess: z.enum(["enabled", "disabled"]) }).parse(await body(request)).notesAccess));
       if (path.length === 4 && path[1] === "users" && path[3] === "certificate-access" && method === "PUT") return json(await cloudAdmin.setCertificateAccess(userId, id(path[2]), z.object({ certificateAccess: z.enum(["enabled", "disabled"]) }).parse(await body(request)).certificateAccess));
       if (path[1] === "import" && path[2] === "users" && path.length === 3 && method === "GET") return json(await cloudAdmin.listImportUsers(userId));
       if (path[1] === "import" && path[2] === "bitwarden" && path.length === 3 && method === "POST") {
         const input = bitwardenImportRequest.parse(await importBody(request));
         const { runBitwardenImport } = await import("@/server/bitwarden-import");
         const result = await runBitwardenImport(input, { user: async (id) => getUser(id), accountKey: unwrapAccountKey, save: (ownerId, key, sites) => repository.importBitwardenSites(ownerId, key, sites) });
         if (!result.ok) throw new AppError(result.message, result.status, result.code);
         return json(result.body, result.status);
       }
       if (path[1] === "export" && path[2] === "bitwarden" && path.length === 3 && method === "POST") {
         const input = bitwardenExportRequest.parse(await body(request));
         const { runBitwardenExport } = await import("@/server/bitwarden-export");
         const result = await runBitwardenExport(input.userId, { user: async (id) => getUser(id), accountKey: unwrapAccountKey, needsKey: (ownerId) => repository.bitwardenExportNeedsKey(ownerId), read: (ownerId, key) => repository.readBitwardenExportSites(ownerId, key) });
         if (!result.ok) throw new AppError(result.message, result.status, result.code);
         return new NextResponse(serializeBitwardenExport(result.body), { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store, private", Pragma: "no-cache", "Content-Disposition": "attachment; filename=\"bitwarden_export.json\"", "X-Export-Count": String(result.count) } });
       }
       if (path[1] === "sync" && path.length === 3) {
         const sync = await syncDeps();
         if (path[2] === "key" && method === "GET") return json(await sync.syncKeyStatus(sync.deps));
         if (path[2] === "key" && method === "POST") { const { action } = z.object({ action: z.enum(["generate", "rotate"]) }).strict().parse(await body(request)); return json(await sync.issueSyncKey(sync.deps, action)); }
         if (path[2] === "key" && method === "DELETE") return json(await sync.revokeSyncKey(sync.deps));
         if (path[2] === "catalog" && method === "GET") {
           const section = z.union([z.literal("all"), z.literal("self"), z.literal("first"), z.coerce.number().int().positive()]).optional().parse(request.nextUrl.searchParams.get("section"));
           const ownerId = section === "all" ? 0 : section === "self" || section === undefined ? userId : section;
           const target = request.nextUrl.searchParams.get("targetUserId");
           const targetUserId = target ? z.coerce.number().int().positive().parse(target) : null;
           return json(await sync.catalogOwners(sync.deps, userId, ownerId, session.key, request.nextUrl.searchParams.get("target"), targetUserId));
         }
         if (path[2] === "connect" && method === "POST") return json(await sync.connectTarget(sync.deps, await body(request)));
         if (path[2] === "push" && method === "POST") return json(await sync.pushItem(sync.deps, userId, session.key, await body(request)));
       }
     }
    if (route === "mail-settings") { await requireAdmin(userId); const env = await cloudflareEnv(); if (method === "GET") return json({ enabled: !!(env.MAIL_API_URL && env.MAIL_API_TOKEN && env.MAIL_FROM), host: "", port: 443, security: "tls", username: "", from: String(env.MAIL_FROM ?? ""), hasPassword: false }); throw new AppError("Cloudflare 邮件服务请通过 Workers Secret 配置", 409); }
     if (route === "vault" && method === "GET") return json(await repository.getVault(userId));
    if (route === "export" && method === "GET") { const response = json(await repository.exportVault(userId)); response.headers.set("Content-Disposition", `attachment; filename="mist-backup-${new Date().toISOString().slice(0, 10)}.json"`); return response; }
    if (route === "categories" && method === "POST") return json({ id: await repository.saveCategory(categoryInput.parse(await body(request)), userId) }, 201);
    if (route === "categories/order" && method === "PUT") return json(await repository.reorderCategories(categoryOrderInput.parse(await body(request)).categories, userId));
    if (path[0] === "categories" && path.length === 2) { const categoryId = id(path[1]); if (method === "PUT") return json({ id: await repository.saveCategory(categoryInput.parse(await body(request)), userId, categoryId) }); if (method === "DELETE") { await repository.deleteCategory(categoryId, userId); return json({ ok: true }); } }
    if (route === "sites" && method === "POST") { const input = siteInput.parse(await body(request)); return json({ id: await repository.saveSite(input, session.key, userId, undefined, await storedSiteAccessPassword(input.accessPassword)) }, 201); }
    if (path[0] === "sites" && path.length === 3 && path[2] === "totp" && method === "POST") return json(await repository.revealSiteTotp(id(path[1]), session.key, userId));
    if (path[0] === "sites" && path.length === 3 && path[2] === "login" && method === "POST") return json(await repository.revealSiteLogin(id(path[1]), session.key, userId));
    if (path[0] === "sites" && path.length === 3 && path[2] === "archive" && method === "PUT") return json(await repository.setSiteArchived(id(path[1]), z.object({ archived: z.boolean() }).parse(await body(request)).archived, userId));
    if (path[0] === "sites" && path.length === 3 && path[2] === "pin" && method === "PUT") return json(await repository.setSitePinned(id(path[1]), z.object({ pinned: z.boolean() }).parse(await body(request)).pinned, userId));
    if (path[0] === "sites" && path.length === 3 && path[2] === "access" && method === "POST") { const { password } = z.object({ password: z.string().min(1, "请输入访问密码").max(SITE_ACCESS_PASSWORD_MAX_LENGTH) }).strict().parse(await body(request)); return json(await unlockOwnSite(id(path[1]), userId, password)); }
    if (path[0] === "sites" && path.length === 3 && path[2] === "clicks") { const siteId = id(path[1]); if (method === "GET") return json(await repository.getSiteClicks(siteId, userId)); if (method === "POST") return json(await repository.recordSiteClick(siteId, z.object({ url: httpUrl }).parse(await body(request)).url, userId)); }
    if (path[0] === "sites" && path.length === 2) { const siteId = id(path[1]); await repository.requireSite(siteId, userId); if (method === "PUT") { const input = siteInput.parse(await body(request)); return json({ id: await repository.saveSite(input, session.key, userId, siteId, await storedSiteAccessPassword(input.accessPassword)) }); } if (method === "DELETE") { await (await cloudflareDatabase()).execute("DELETE FROM sites WHERE id=? AND user_id=?", [siteId, userId]); return json({ ok: true }); } }
    if (route === "credentials" && method === "POST") return json({ id: await repository.saveCredential(credentialInput.parse(await body(request)), session.key, userId) }, 201);
    if (path[0] === "credentials" && path.length >= 2) { const credentialId = id(path[1]); await repository.requireCredential(credentialId, userId); if (path.length === 3 && path[2] === "reveal" && method === "POST") return json(await repository.revealCredential(credentialId, session.key, userId, "password")); if (path.length === 2 && method === "PUT") return json({ id: await repository.saveCredential(credentialInput.parse(await body(request)), session.key, userId, credentialId) }); if (path.length === 2 && method === "DELETE") { await (await cloudflareDatabase()).execute("DELETE FROM credentials WHERE id=? AND user_id=?", [credentialId, userId]); return json({ ok: true }); } }
    if (path[0] === "notes") { await requireNotesAccess(userId); if (route === "notes" && method === "GET") { const query = z.object({ q: z.string().max(200).optional(), from: z.coerce.number().int().optional(), to: z.coerce.number().int().optional(), archived: z.enum(["1"]).optional().transform((value) => value === "1"), cursor: z.string().optional(), sort: z.enum(["updated", "created", "title", "weigh"]).default("updated") }).parse(Object.fromEntries(request.nextUrl.searchParams)); return json(await cloudNotes.listNotes(userId, query, session)); } if (route === "notes/order" && method === "PUT") { const { ids } = z.strictObject({ ids: z.array(z.number().int().positive()).min(1).max(NOTES_PAGE_SIZE).refine((ids) => new Set(ids).size === ids.length, "笔记排序无效") }).parse(await body(request)); return json(await cloudNotes.reorderNotes(userId, ids, session)); }
     if (route === "notes/calendar" && method === "GET") { const query = z.object({ edges: z.string().transform((value) => value.split(",").map(Number)), q: z.string().max(200).optional(), archived: z.enum(["1"]).optional().transform((value) => value === "1") }).parse(Object.fromEntries(request.nextUrl.searchParams)); return json({ active: await cloudNotes.noteCalendar(userId, query.edges, query.q, query.archived, session) }); } if ((route === "notes" && method === "POST") || (path.length === 2 && method === "PUT")) { const noteId = path.length === 2 ? id(path[1]) : undefined; const parsed = await noteForm(request, userId); const result = await cloudNotes.saveNote(session, parsed.body, parsed.manifest, parsed.files, noteId); await persistSession(session); return json(result, noteId === undefined ? 201 : 200); } if (path.length === 3 && path[2] === "unlock" && method === "POST") { await cloudNotes.unlockNote(session, id(path[1]), z.object({ password: z.string().min(1).max(NOTE_PASSWORD_MAX_LENGTH) }).parse(await body(request)).password); await persistSession(session); return json(await cloudNotes.getNote(userId, id(path[1]), session, true)); } if (path.length === 3 && path[2] === "lock" && method === "POST") return json(cloudNotes.relockNote(session, id(path[1]))); if (path.length === 3 && path[2] === "access" && method === "PATCH") { const input = noteAccessInput.parse(await body(request)); return json(await cloudNotes.updateNoteAccess(session, id(path[1]), input.action === "remove" ? { accessPassword: null } : { accessPassword: input.accessPassword, ...(input.action === "protect" && input.accessHint !== undefined ? { accessHint: input.accessHint } : {}) })); } if (path.length === 2 && method === "PATCH") return json(await cloudNotes.organizeNote(userId, id(path[1]), z.union([z.object({ pinned: z.boolean() }), z.object({ archived: z.boolean() }), z.object({ weigh: z.number().int() })]).parse(await body(request)), session)); if (path.length === 2 && method === "GET") return json(await cloudNotes.getNote(userId, id(path[1]), session)); if (path.length === 2 && method === "DELETE") return json(await cloudNotes.deleteNote(userId, id(path[1]), session)); if (path.length === 3 && path[2] === "shares" && method === "GET") return json(await listNoteLinks(userId, id(path[1]))); if (path.length === 3 && path[2] === "shares" && method === "POST") { const input = z.object({ expiresAt: z.number().int().nonnegative().max(8640000000000000).nullable().optional(), accessPassword: z.string().max(NOTE_PASSWORD_MAX_LENGTH).nullable().optional() }).strict().parse(await body(request)); return json(await createNoteLink(userId, id(path[1]), input), 201); } if (path.length === 4 && path[2] === "shares" && method === "DELETE") return json(await deleteNoteLink(userId, id(path[1]), id(path[3]))); if (path.length === 4 && path[2] === "attachments" && method === "GET") return attachmentResponse(request, await cloudNotes.getNoteAttachment(userId, id(path[1]), id(path[3]), session)); }
    if (route === "memo") { if (method === "GET") return json(await cloudMemo.getMemo(userId)); if (method === "PUT") return json(await cloudMemo.saveMemo(userId, await request.formData(), () => assertActiveSession(session))); if (method === "DELETE") return json(await cloudMemo.deleteMemo(userId, z.object({ revision: z.number().int().nonnegative() }).parse(await body(request)).revision)); }
    if (path[0] === "memo" && path[1] === "attachments" && path.length === 3 && method === "GET") return attachmentResponse(request, await cloudMemo.getMemoAttachment(userId, id(path[2])));
    if (route === "certificates" && method === "POST") return json({ id: await repository.saveCertificate(certificateInput.parse(await body(request)), userId) }, 201);
     if (path[0] === "certificates" && path.length === 2) { const certificateId = id(path[1]); await repository.requireCertificate(certificateId, userId); if (method === "PUT") return json({ id: await repository.saveCertificate(certificateInput.parse(await body(request)), userId, certificateId) }); if (method === "DELETE") { await (await cloudflareDatabase()).execute("DELETE FROM certificates WHERE id=? AND user_id=?", [certificateId, userId]); return json({ ok: true }); } }
     if (path[0] === "certificates" && path.length === 3 && path[2] === "check" && method === "POST") return json({ error: cloudflareCertificateChecksDisabled }, 501);
    return json({ error: "接口不存在" }, 404);
  } catch (error) {
    if (error instanceof ZodError) return json({ error: error.issues[0]?.message || "请检查填写内容" }, 400);
    if (error instanceof AppError) return json({ error: error.message, ...(error.code ? { code: error.code } : {}) }, error.status);
    console.error("Mist Cloudflare API failure:", error);
    return json(failureDetail(error), 500);
  }
}






