import { AppError, getUser, hasCertificateAccess } from "./auth";
import { cloudflareDatabase, listValue, parseJson } from "./db";
import { decryptWeb, encryptWeb } from "../crypto-web";
import { generateTotpUniversal } from "../crypto-universal";
import type { CategoryInput, CategoryPosition, CredentialInput, SiteInput, CertificateInput, VaultData } from "../../lib/types";
import { compareWeigh, MAX_CATEGORY_LEVELS } from "../../lib/categories";
import { DEFAULT_CATEGORY_ICON, isCategoryIconId } from "../../lib/category-icons";
import { MAX_PINNED_SITES } from "../../lib/sites";
import type { BitwardenPreparedSite } from "../../lib/bitwarden-import";
import { bitwardenExportDecryptError, bitwardenExportKeyMessage, type BitwardenExportSite } from "../../lib/bitwarden-export";
import { normalizeTotpSecret } from "../../lib/validation";
import { siteLoginContext } from "../site-login";
import { siteTotpContext } from "../site-totp";

function rowSite(row: Record<string, unknown>) {
  return {
    id: Number(row.id), name: String(row.name), description: String(row.description ?? ""), categoryId: row.category_id === null ? null : Number(row.category_id), credentialId: row.credential_id === null ? null : Number(row.credential_id),
    links: listValue(row.links), tags: listValue(row.tags), isPublic: !!row.is_public, monitor: Number(row.monitor) === 1, archivedAt: row.archived_at === null ? null : Number(row.archived_at),
    hasTotp: !!row.has_totp, pinned: !!row.pinned, createdAt: Number(row.created_at), updatedAt: Number(row.updated_at), clickCount: Number(row.click_count ?? 0),
    lastClickedAt: row.last_clicked_at === null ? null : Number(row.last_clicked_at), status: Number(row.status) as 0 | 1, checkedAt: row.checked_at === null ? null : Number(row.checked_at),
    checkError: String(row.check_error ?? ""), weigh: Number(row.weigh),
    loginUsername: row.login_username == null ? "" : String(row.login_username), hasLoginPassword: !!row.has_login_password,
    hasAccessPassword: row.has_access_password != null ? !!row.has_access_password : !!row.access_password,
  };
}
function rowCategory(row: Record<string, unknown>) { return { id: Number(row.id), name: String(row.name), icon: isCategoryIconId(String(row.icon)) ? String(row.icon) as never : DEFAULT_CATEGORY_ICON, parentId: row.parent_id === null ? null : Number(row.parent_id), weigh: Number(row.weigh) }; }

export async function getPublicVault(): Promise<VaultData> {
  const rows = await (await cloudflareDatabase()).query<Record<string, unknown>>("SELECT id,name,description,links,tags,is_public,monitor,weigh,created_at,updated_at,status,checked_at,CASE WHEN access_password IS NOT NULL THEN 1 ELSE 0 END AS has_access_password FROM sites WHERE is_public = 1 AND archived_at IS NULL");
  return { categories: [], credentials: [], certificates: [], sites: rows.map((row) => ({ ...rowSite({ ...row, category_id: null, credential_id: null, pinned: 0, has_totp: 0, archived_at: null, click_count: 0, last_clicked_at: null, check_error: "" }), isPublic: true })).sort(compareWeigh) };
}

export async function getVault(userId: number): Promise<VaultData> {
  const database = await cloudflareDatabase();
  const [categoryRows, siteRows, credentialRows, certificateRows] = await Promise.all([
    database.query<Record<string, unknown>>("SELECT * FROM categories WHERE user_id = ?", [userId]),
    database.query<Record<string, unknown>>("SELECT * FROM sites WHERE user_id = ?", [userId]),
    database.query<Record<string, unknown>>("SELECT id,title,username,has_password,updated_at FROM credentials WHERE user_id = ?", [userId]),
    hasCertificateAccess(userId).then((allowed) => allowed ? database.query<Record<string, unknown>>("SELECT * FROM certificates WHERE user_id = ?", [userId]) : []),
  ]);
  return {
    categories: categoryRows.map(rowCategory).sort(compareWeigh),
    sites: siteRows.map(rowSite).sort(compareWeigh),
    credentials: credentialRows.map((row) => ({ id: Number(row.id), title: String(row.title), username: String(row.username), hasPassword: !!row.has_password, updatedAt: Number(row.updated_at) })),
    certificates: certificateRows.map((row) => ({ id: Number(row.id), userId: Number(row.user_id), name: String(row.name), url: String(row.url), notifyEmail: String(row.notify_email), status: Number(row.status) as 0 | 1 | 2, issuer: String(row.issuer ?? ""), validFrom: row.valid_from === null ? null : Number(row.valid_from), expiresAt: row.expires_at === null ? null : Number(row.expires_at), fingerprint: String(row.fingerprint ?? ""), checkedAt: row.checked_at === null ? null : Number(row.checked_at), checkError: String(row.check_error ?? ""), createdAt: Number(row.created_at), updatedAt: Number(row.updated_at) })),
  };
}

export async function requireCredential(id: number, userId: number) {
  const row = await (await cloudflareDatabase()).first<Record<string, unknown>>("SELECT * FROM credentials WHERE id = ? AND user_id = ?", [id, userId]);
  if (!row) throw new AppError("凭据不存在", 404);
  return row;
}

export async function saveCredential(input: CredentialInput, key: Uint8Array, userId: number, id?: number) {
  const database = await cloudflareDatabase();
  const old = id === undefined ? null : await requireCredential(id, userId);
  const cryptoRef = old ? String(old.crypto_ref) : crypto.randomUUID();
  let previous = { password: "" };
  if (old) previous = parseJson(await decryptWeb(String(old.encrypted), key, cryptoRef), previous);
  const password = input.password ?? previous.password;
  const encrypted = await encryptWeb(JSON.stringify({ password }), key, cryptoRef);
  const values = [input.title, input.username, encrypted, password ? 1 : 0, Date.now()];
  if (old) { await database.execute("UPDATE credentials SET title = ?, username = ?, encrypted = ?, has_password = ?, updated_at = ? WHERE id = ? AND user_id = ?", [...values, id, userId]); return id!; }
  const result = await database.execute("INSERT INTO credentials (user_id,title,username,encrypted,has_password,crypto_ref,updated_at) VALUES (?,?,?,?,?,?,?)", [userId, input.title, input.username, encrypted, password ? 1 : 0, cryptoRef, Date.now()]);
  return Number(result.lastInsertRowid);
}

export async function revealCredential(id: number, key: Uint8Array, userId: number, kind: "password") {
  if (kind !== "password") throw new AppError("操作无效");
  const row = await requireCredential(id, userId); const secret = parseJson<{ password: string }>(await decryptWeb(String(row.encrypted), key, String(row.crypto_ref)), { password: "" });
  return { password: secret.password };
}

async function writeSiteLogin(username: string, password: string, key: Uint8Array, old: Record<string, unknown> | null) {
  if (!username && !password) return { loginUsername: "", loginEncrypted: null as string | null, loginRef: "", hasLoginPassword: 0 };
  const loginRef = old?.login_ref ? String(old.login_ref) : crypto.randomUUID();
  return { loginUsername: username, loginEncrypted: await encryptWeb(JSON.stringify({ password }), key, siteLoginContext(loginRef)), loginRef, hasLoginPassword: password ? 1 : 0 };
}
async function siteLoginForSave(input: SiteInput, key: Uint8Array, old: Record<string, unknown> | null, credentialId: number | null, selected: Record<string, unknown> | null) {
  if (input.credential) {
    const previous = old?.login_encrypted ? parseJson<{ password: string }>(await decryptWeb(String(old.login_encrypted), key, siteLoginContext(String(old.login_ref ?? ""))), { password: "" }).password : "";
    return writeSiteLogin(input.credential.username, input.credential.password ?? previous, key, old);
  }
  const previousCredentialId = old?.credential_id == null ? null : Number(old.credential_id);
  if (selected && credentialId !== previousCredentialId) {
    const password = parseJson<{ password: string }>(await decryptWeb(String(selected.encrypted), key, String(selected.crypto_ref)), { password: "" }).password;
    return writeSiteLogin(String(selected.username ?? ""), password, key, old);
  }
  return { loginUsername: old?.login_username == null ? "" : String(old.login_username), loginEncrypted: old?.login_encrypted ? String(old.login_encrypted) : null, loginRef: old?.login_ref == null ? "" : String(old.login_ref), hasLoginPassword: old?.has_login_password ? 1 : 0 };
}

export async function revealSiteLogin(id: number, key: Uint8Array, userId: number) {
  const site = await requireSite(id, userId);
  if (!site.login_username && !site.login_encrypted) throw new AppError("这个站点未保存登录信息", 404);
  const password = site.login_encrypted ? parseJson<{ password: string }>(await decryptWeb(String(site.login_encrypted), key, siteLoginContext(String(site.login_ref ?? ""))), { password: "" }).password : "";
  return { username: String(site.login_username ?? ""), password };
}

export async function requireSite(id: number, userId: number) {
  const row = await (await cloudflareDatabase()).first<Record<string, unknown>>("SELECT * FROM sites WHERE id = ? AND user_id = ?", [id, userId]);
  if (!row) throw new AppError("站点不存在", 404); return row;
}

async function requireCategory(id: number, userId: number) {
  const row = await (await cloudflareDatabase()).first<Record<string, unknown>>("SELECT * FROM categories WHERE id = ? AND user_id = ?", [id, userId]);
  if (!row) throw new AppError("分类不存在", 404); return row;
}

async function pinCapacity(userId: number) {
  const row = await (await cloudflareDatabase()).first<{ count: number }>("SELECT COUNT(*) AS count FROM sites WHERE user_id = ? AND pinned = 1", [userId]);
  if (Number(row?.count ?? 0) >= MAX_PINNED_SITES) throw new AppError(`每个用户最多置顶 ${MAX_PINNED_SITES} 个站点，请先取消其他置顶`, 409);
}

export async function saveSite(input: SiteInput, key: Uint8Array, userId: number, id?: number, accessPassword?: string | null) {
  const database = await cloudflareDatabase();
  if (input.categoryId) await requireCategory(input.categoryId, userId);
  const old = id === undefined ? null : await requireSite(id, userId);
  if (old?.archived_at !== null && (input.pinned || input.isPublic)) throw new AppError("请先取消归档，再置顶或公开站点", 409);
  if (input.pinned && !old?.pinned) await pinCapacity(userId);
  let credentialId = input.credentialId ?? null;
  if (input.newCredential) credentialId = await saveCredential(input.newCredential, key, userId);
  const selected = credentialId ? await requireCredential(credentialId, userId) : null;
  const login = await siteLoginForSave(input, key, old, credentialId, selected);
  const totpRef = old ? String(old.totp_ref) : crypto.randomUUID();
  const normalized = input.totpSecret === undefined ? undefined : input.totpSecret.trim() ? normalizeTotpSecret(input.totpSecret) : "";
  const totpSecret = normalized === undefined ? (old?.totp_secret ? String(old.totp_secret) : null) : normalized ? await encryptWeb(normalized, key, siteTotpContext(totpRef)) : null;
  const nextAccess = accessPassword === undefined ? (old?.access_password == null ? null : String(old.access_password)) : accessPassword;
  const values = [input.name, input.description, input.categoryId, credentialId, JSON.stringify(input.links), JSON.stringify(input.tags ?? (old ? listValue(old.tags) : [])), input.pinned ? 1 : 0, input.isPublic ? 1 : 0, input.monitor ? 1 : 0, input.weigh ?? (old ? Number(old.weigh) : 0), totpSecret, totpRef, totpSecret ? 1 : 0, login.loginUsername, login.loginEncrypted, login.loginRef, login.hasLoginPassword, nextAccess];
  const now = Date.now();
  if (old) {
    const changed = JSON.stringify(input.links) !== String(old.links);
    await database.execute("UPDATE sites SET name=?,description=?,category_id=?,credential_id=?,links=?,tags=?,pinned=?,is_public=?,monitor=?,weigh=?,totp_secret=?,totp_ref=?,has_totp=?,login_username=?,login_encrypted=?,login_ref=?,has_login_password=?,access_password=?,updated_at=?,status=?,checked_at=?,check_error=? WHERE id=? AND user_id=?", [...values, now, changed ? 0 : Number(old.status), changed ? null : old.checked_at, changed ? "" : String(old.check_error ?? ""), id, userId]);
    return id;
  }
  const result = await database.execute("INSERT INTO sites (user_id,name,description,category_id,credential_id,links,tags,pinned,is_public,monitor,weigh,totp_secret,totp_ref,has_totp,login_username,login_encrypted,login_ref,has_login_password,access_password,created_at,updated_at,status,checked_at,check_error,archived_at,click_count,last_clicked_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [userId, ...values, now, now, 0, null, "", null, 0, null]);
  const created = Number(result.lastInsertRowid);
  if ((input.weigh ?? 0) === 0) await database.execute("UPDATE sites SET weigh = ? WHERE id = ?", [created, created]);
  return created;
}

export async function importBitwardenSites(userId: number, key: Uint8Array, prepared: BitwardenPreparedSite[]) {
  const owner = await getUser(userId);
  if (!owner || owner.status !== 1) throw new AppError("请选择有效用户", 404);
  if (!prepared.length) throw new AppError("没有可导入的登录条目");
  const database = await cloudflareDatabase();
  const ids: number[] = [];
  for (const item of prepared) {
    const now = Date.now();
    const hasPassword = item.password.length > 0;
    const loginRef = hasPassword ? crypto.randomUUID() : "";
    const totpRef = crypto.randomUUID();
    const totpSecret = item.totpSecret ? await encryptWeb(normalizeTotpSecret(item.totpSecret), key, siteTotpContext(totpRef)) : null;
    const loginEncrypted = hasPassword ? await encryptWeb(JSON.stringify({ password: item.password }), key, siteLoginContext(loginRef)) : null;
    const result = await database.execute("INSERT INTO sites (user_id,name,description,category_id,credential_id,links,tags,pinned,is_public,weigh,totp_secret,totp_ref,has_totp,login_username,login_encrypted,login_ref,has_login_password,access_password,created_at,updated_at,status,checked_at,check_error,archived_at,click_count,last_clicked_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [userId, item.name, item.description, null, null, JSON.stringify(item.links), "[]", 0, 0, 0, totpSecret, totpRef, totpSecret ? 1 : 0, item.username, loginEncrypted, loginRef, hasPassword ? 1 : 0, null, now, now, 0, null, "", null, 0, null]);
    const id = Number(result.lastInsertRowid);
    await database.execute("UPDATE sites SET weigh = ? WHERE id = ?", [id, id]);
    ids.push(id);
  }
  return ids;
}

function exportLoginPassword(value: string) {
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "";
  const password = (parsed as { password?: unknown }).password;
  return typeof password === "string" ? password : "";
}
export async function bitwardenExportNeedsKey(userId: number) {
  const row = await (await cloudflareDatabase()).first<{ id: number }>("SELECT id FROM sites WHERE user_id = ? AND ((login_encrypted IS NOT NULL AND login_encrypted != '') OR (totp_secret IS NOT NULL AND totp_secret != '')) LIMIT 1", [userId]);
  return !!row;
}
export async function readBitwardenExportSites(userId: number, key: Uint8Array | null) {
  const rows = await (await cloudflareDatabase()).query<Record<string, unknown>>("SELECT id,name,description,links,login_username,login_encrypted,login_ref,totp_secret,totp_ref,created_at,updated_at,weigh FROM sites WHERE user_id = ?", [userId]);
  const ordered = rows.map((row) => ({
    id: Number(row.id), weigh: Number(row.weigh ?? 0), name: String(row.name ?? ""), description: String(row.description ?? ""),
    links: listValue(row.links), username: row.login_username == null ? "" : String(row.login_username),
    loginEncrypted: row.login_encrypted == null ? "" : String(row.login_encrypted), loginRef: row.login_ref == null ? "" : String(row.login_ref),
    totpSecret: row.totp_secret == null ? "" : String(row.totp_secret), totpRef: row.totp_ref == null ? "" : String(row.totp_ref),
    createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
  })).sort(compareWeigh);
  const sites: BitwardenExportSite[] = [];
  for (const row of ordered) {
    const needsCipher = !!row.loginEncrypted || !!row.totpSecret;
    if (needsCipher && !key) throw new AppError(bitwardenExportKeyMessage, 409, "EXPORT_KEY_UNAVAILABLE");
    let password = "";
    let totp = "";
    if (needsCipher && key) {
      try {
        if (row.loginEncrypted) password = exportLoginPassword(await decryptWeb(row.loginEncrypted, key, siteLoginContext(row.loginRef)));
        if (row.totpSecret) totp = await decryptWeb(row.totpSecret, key, siteTotpContext(row.totpRef));
      } catch { throw new AppError(bitwardenExportDecryptError(row.name), 409); }
    }
    sites.push({ name: row.name, description: row.description, links: row.links, username: row.username, password, totp, createdAt: row.createdAt, updatedAt: row.updatedAt });
  }
  return sites;
}

export async function revealSiteTotp(id: number, key: Uint8Array, userId: number) {
  const site = await requireSite(id, userId); if (!site.totp_secret) throw new AppError("这个站点未设置验证器");
  const secret = await decryptWeb(String(site.totp_secret), key, siteTotpContext(String(site.totp_ref)));
  return generateTotpUniversal(secret);
}

export async function setSitePinned(id: number, pinned: boolean, userId: number) { const site = await requireSite(id, userId); if (site.archived_at !== null && pinned) throw new AppError("请先取消归档，再置顶或公开站点", 409); if (pinned && !site.pinned) await pinCapacity(userId); await (await cloudflareDatabase()).execute("UPDATE sites SET pinned = ?, updated_at = ? WHERE id = ? AND user_id = ?", [pinned ? 1 : 0, Date.now(), id, userId]); return { id, pinned }; }
export async function setSiteArchived(id: number, archived: boolean, userId: number) { const site = await requireSite(id, userId); const now = Date.now(); await (await cloudflareDatabase()).execute("UPDATE sites SET archived_at=?,pinned=?,is_public=?,updated_at=?,status=?,checked_at=?,check_error=? WHERE id=? AND user_id=?", [archived ? now : null, archived ? 0 : Number(site.pinned), archived ? 0 : Number(site.is_public), now, archived ? Number(site.status) : 0, archived ? site.checked_at : null, archived ? String(site.check_error ?? "") : "", id, userId]); return { id, archivedAt: archived ? now : null }; }

function validateCategoryTree(rows: CategoryPosition[]) { const parents = new Map(rows.map((row) => [row.id, row.parentId])); const levels = new Map<number, number>(); for (const row of rows) { const chain = new Set<number>(); let current: number | null = row.id; while (current !== null && !levels.has(current)) { if (!parents.has(current) || chain.has(current)) throw new AppError("分类层级无效"); chain.add(current); current = parents.get(current)!; } let level = current === null ? 0 : levels.get(current)!; for (const id of [...chain].reverse()) { if (++level > MAX_CATEGORY_LEVELS) throw new AppError(`分类最多支持 ${MAX_CATEGORY_LEVELS} 级`); levels.set(id, level); } } }
export async function saveCategory(input: CategoryInput, userId: number, id?: number) { const database = await cloudflareDatabase(); const old = id === undefined ? null : await requireCategory(id, userId); const parentId = input.parentId === undefined ? (old ? (old.parent_id === null ? null : Number(old.parent_id)) : null) : input.parentId; if (parentId !== null) await requireCategory(parentId, userId); const values = [input.name, input.icon ?? (old ? String(old.icon) : DEFAULT_CATEGORY_ICON), parentId, input.weigh ?? (old ? Number(old.weigh) : 0)]; if (old) { await database.execute("UPDATE categories SET name=?,icon=?,parent_id=?,weigh=? WHERE id=? AND user_id=?", [...values, id, userId]); return id; } const result = await database.execute("INSERT INTO categories (user_id,name,icon,parent_id,weigh) VALUES (?,?,?,?,?)", [userId, ...values]); return Number(result.lastInsertRowid); }
export async function reorderCategories(rows: CategoryPosition[], userId: number) { const database = await cloudflareDatabase(); const owned = (await database.query<Record<string, unknown>>("SELECT * FROM categories WHERE user_id = ?", [userId])).map(rowCategory); const ids = new Set(owned.map((row) => row.id)); if (rows.length !== owned.length || rows.some((row) => !ids.has(row.id) || (row.parentId !== null && !ids.has(row.parentId)))) throw new AppError("分类列表已变更，请刷新后重试", 409); validateCategoryTree(rows); await database.execute("UPDATE categories SET parent_id = NULL WHERE user_id = ?", [userId]); for (const row of rows) await database.execute("UPDATE categories SET parent_id=?,weigh=? WHERE id=? AND user_id=?", [row.parentId, row.weigh, row.id, userId]); return (await database.query<Record<string, unknown>>("SELECT * FROM categories WHERE user_id = ?", [userId])).map(rowCategory).sort(compareWeigh); }
export async function deleteCategory(id: number, userId: number) { const category = await requireCategory(id, userId); const database = await cloudflareDatabase(); await database.execute("UPDATE categories SET parent_id=? WHERE parent_id=? AND user_id=?", [category.parent_id, id, userId]); await database.execute("DELETE FROM categories WHERE id=? AND user_id=?", [id, userId]); }
export async function getSiteClicks(id: number, userId: number) { await requireSite(id, userId); return (await (await cloudflareDatabase()).query<Record<string, unknown>>("SELECT c.*, u.username FROM site_clicks c LEFT JOIN users u ON c.user_id=u.id WHERE c.site_id=? ORDER BY c.clicked_at DESC,c.id DESC LIMIT 20", [id])).map((row) => ({ id: Number(row.id), siteId: Number(row.site_id), userId: row.user_id === null ? null : Number(row.user_id), username: row.username === null ? null : String(row.username), linkLabel: String(row.link_label), url: String(row.url), clickedAt: Number(row.clicked_at) })); }
export async function recordSiteClick(id: number, url: string, userId: number) { const site = await requireSite(id, userId); const links = listValue(site.links); if (!links.includes(url)) throw new AppError("网址入口不存在", 404); const now = Date.now(); const database = await cloudflareDatabase(); await database.execute("INSERT INTO site_clicks (site_id,user_id,link_label,url,clicked_at) VALUES (?,?,?,?,?)", [id, userId, new URL(url).hostname, url, now]); await database.execute("UPDATE sites SET click_count=click_count+1,last_clicked_at=? WHERE id=?", [now, id]); return { id, clickCount: Number(site.click_count ?? 0) + 1, lastClickedAt: now }; }

export async function requireCertificate(id: number, userId: number) { if (!await hasCertificateAccess(userId)) throw new AppError("证书功能尚未授权，请联系管理员", 403); const row = await (await cloudflareDatabase()).first<Record<string, unknown>>("SELECT * FROM certificates WHERE id=? AND user_id=?", [id, userId]); if (!row) throw new AppError("证书不存在", 404); return row; }
export async function saveCertificate(input: CertificateInput, userId: number, id?: number) { const database = await cloudflareDatabase(); if (!await hasCertificateAccess(userId)) throw new AppError("证书功能尚未授权，请联系管理员", 403); const old = id === undefined ? null : await requireCertificate(id, userId); const now = Date.now(); if (old) { await database.execute("UPDATE certificates SET name=?,url=?,notify_email=?,updated_at=? WHERE id=? AND user_id=?", [input.name,input.url,input.notifyEmail,now,id,userId]); return id; } const result = await database.execute("INSERT INTO certificates (user_id,name,url,notify_email,created_at,updated_at,status,issuer,valid_from,expires_at,fingerprint,checked_at,check_error) VALUES (?,?,?,?,?,?,0,'',NULL,NULL,'',NULL,'')", [userId,input.name,input.url,input.notifyEmail,now,now]); return Number(result.lastInsertRowid); }

export async function exportVault(userId: number) { const user = await (await cloudflareDatabase()).first<Record<string, unknown>>("SELECT * FROM users WHERE id=?", [userId]); if (!user) throw new AppError("账号不存在",401); const database=await cloudflareDatabase(); return { format:"mist-vault",version:5,createdAt:new Date().toISOString(),account:user,tables:{categories:await database.query("SELECT * FROM categories WHERE user_id=?",[userId]),sites:await database.query("SELECT * FROM sites WHERE user_id=?",[userId]),credentials:await database.query("SELECT * FROM credentials WHERE user_id=?",[userId]),certificates:await database.query("SELECT * FROM certificates WHERE user_id=?",[userId])} }; }

