import { randomUUID } from "node:crypto";
import { and, desc, eq, getTableColumns, isNull, sql } from "drizzle-orm";
import { db, database } from "./db";
import type { DatabaseAdapter } from "./db/types";
import { categories, credentials, sites, siteClicks, certificates, users } from "./schema";
import { decrypt, encrypt, generateTotp } from "./crypto";
import { AppError, getUser, userProfile, hasCertificateAccess, requireCertificateAccess } from "./auth";
import type { CategoryInput, CategoryPosition, CredentialInput, SiteInput, CertificateInput, VaultData } from "../lib/types";
import { canReparentCategory, compareWeigh, MAX_CATEGORY_LEVELS } from "../lib/categories";
import { getSiteSettings } from "./site-settings";
import { MAX_PINNED_SITES } from "../lib/sites";
import { DEFAULT_CATEGORY_ICON, isCategoryIconId } from "../lib/category-icons";
import type { BitwardenPreparedSite } from "../lib/bitwarden-import";
import { bitwardenExportDecryptError, bitwardenExportKeyMessage, type BitwardenExportSite } from "../lib/bitwarden-export";
import { normalizeTotpSecret } from "../lib/validation";
import { siteLoginContext } from "./site-login";
import { siteTotpContext } from "./site-totp";

const publicFields = { id: credentials.id, title: credentials.title, username: credentials.username, hasPassword: credentials.hasPassword, updatedAt: credentials.updatedAt };
const siteHasAccessPassword = sql<boolean>`${sites.accessPassword} IS NOT NULL`.mapWith(Boolean);
const { totpSecret: _totpSecret, totpRef: _totpRef, loginEncrypted: _loginEncrypted, loginRef: _loginRef, accessPassword: _accessPassword, ...sitePublicFields } = getTableColumns(sites);
void _totpSecret; void _totpRef; void _loginEncrypted; void _loginRef; void _accessPassword;
export function getPublicVault(): VaultData {
  // Keep this allowlist separate from authenticated fields, including future additions.
  const records = db().select({
    id: sites.id, name: sites.name, description: sites.description, links: sites.links, tags: sites.tags,
    isPublic: sites.isPublic, weigh: sites.weigh, createdAt: sites.createdAt, updatedAt: sites.updatedAt,
    status: sites.status, checkedAt: sites.checkedAt, monitor: sites.monitor, hasAccessPassword: siteHasAccessPassword,
  }).from(sites).where(and(eq(sites.isPublic, true), isNull(sites.archivedAt))).all().sort(compareWeigh);
  return { categories: [], credentials: [], certificates: [], sites: records.map((site) => ({
    ...site, categoryId: null, credentialId: null, pinned: false, hasTotp: false, archivedAt: null, monitor: site.monitor,
    clickCount: 0, lastClickedAt: null, checkError: "", loginUsername: "", hasLoginPassword: false,
  })) };
}
export async function getPublicVaultAsync(adapter?: DatabaseAdapter): Promise<VaultData> {
  const connection = adapter ?? await database();
  const rows = await connection.query<{
    id: number; name: string; description: string; links: string; tags: string;
    is_public: number; weigh: number; created_at: number; updated_at: number;
    status: number; checked_at: number | null; monitor: number; has_access_password: number;
  }>(`SELECT id, name, description, links, tags, is_public, weigh, created_at, updated_at, status, checked_at, monitor,
      CASE WHEN access_password IS NOT NULL THEN 1 ELSE 0 END AS has_access_password
      FROM sites WHERE is_public = 1 AND archived_at IS NULL`);
  const parseList = (value: string) => {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
    } catch { return []; }
  };
  return {
    categories: [], credentials: [], certificates: [],
    sites: rows.map((site) => ({
      id: site.id, name: site.name, description: site.description, links: parseList(site.links), tags: parseList(site.tags),
      isPublic: !!site.is_public, weigh: site.weigh, createdAt: site.created_at, updatedAt: site.updated_at,
      status: site.status as 0 | 1, checkedAt: site.checked_at, monitor: site.monitor === 1, categoryId: null, credentialId: null,
      pinned: false, hasTotp: false, archivedAt: null, clickCount: 0, lastClickedAt: null, checkError: "",
      loginUsername: "", hasLoginPassword: false, hasAccessPassword: !!site.has_access_password,
    })).sort(compareWeigh),
  };
}

export function getVault(userId: number) {
  return {
    categories: db().select().from(categories).where(eq(categories.userId, userId)).all().sort(compareWeigh), sites: db().select({ ...sitePublicFields, hasAccessPassword: siteHasAccessPassword }).from(sites).where(eq(sites.userId, userId)).all().sort(compareWeigh),
    credentials: db().select(publicFields).from(credentials).where(eq(credentials.userId, userId)).all(),
    certificates: hasCertificateAccess(userId) ? db().select().from(certificates).where(eq(certificates.userId, userId)).all() : [],
  };
}
export async function getVaultAsync(userId: number, adapter?: DatabaseAdapter): Promise<VaultData> {
  const connection = adapter ?? await database();
  const [categoryRows, siteRows, credentialRows, userRow] = await Promise.all([
    connection.query<{ id: number; name: string; icon: string; parent_id: number | null; weigh: number; user_id: number }>(
      "SELECT id, name, icon, parent_id, weigh, user_id FROM categories WHERE user_id = ?", [userId],
    ),
    connection.query<{
      id: number; name: string; description: string; category_id: number | null; credential_id: number | null;
      links: string; tags: string; is_public: number; archived_at: number | null; monitor: number; has_totp: number;
      login_username: string; has_login_password: number; has_access_password: number;
      pinned: number; created_at: number; updated_at: number; click_count: number; last_clicked_at: number | null;
      status: number; checked_at: number | null; check_error: string; weigh: number; user_id: number;
    }>("SELECT id, name, description, category_id, credential_id, links, tags, is_public, archived_at, monitor, has_totp, login_username, has_login_password, CASE WHEN access_password IS NOT NULL THEN 1 ELSE 0 END AS has_access_password, pinned, created_at, updated_at, click_count, last_clicked_at, status, checked_at, check_error, weigh, user_id FROM sites WHERE user_id = ?", [userId]),
    connection.query<{ id: number; title: string; username: string; has_password: number; updated_at: number }>(
      "SELECT id, title, username, has_password, updated_at FROM credentials WHERE user_id = ?", [userId],
    ),
    connection.first<{ certificate_access: string }>("SELECT certificate_access FROM users WHERE id = ?", [userId]),
  ]);
  const certificatesRows = userRow?.certificate_access === "enabled"
    ? await connection.query<Record<string, unknown>>("SELECT * FROM certificates WHERE user_id = ?", [userId])
    : [];
  const list = (value: string) => {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
    } catch { return []; }
  };
  return {
    categories: categoryRows.map((row) => ({ id: row.id, name: row.name, icon: isCategoryIconId(row.icon) ? row.icon : DEFAULT_CATEGORY_ICON, parentId: row.parent_id, weigh: row.weigh, userId: row.user_id })),
    sites: siteRows.map((row) => ({
      id: row.id, name: row.name, description: row.description, categoryId: row.category_id, credentialId: row.credential_id,
      links: list(row.links), tags: list(row.tags), isPublic: !!row.is_public, monitor: row.monitor === 1, archivedAt: row.archived_at,
      hasTotp: !!row.has_totp, loginUsername: row.login_username, hasLoginPassword: !!row.has_login_password, hasAccessPassword: !!row.has_access_password,
      pinned: !!row.pinned, createdAt: row.created_at, updatedAt: row.updated_at,
      clickCount: row.click_count, lastClickedAt: row.last_clicked_at, status: row.status as 0 | 1,
      checkedAt: row.checked_at, checkError: row.check_error, weigh: row.weigh, userId: row.user_id,
    })).sort(compareWeigh),
    credentials: credentialRows.map((row) => ({ id: row.id, title: row.title, username: row.username, hasPassword: !!row.has_password, updatedAt: row.updated_at })),
    certificates: certificatesRows.map((row) => ({
      id: Number(row.id), userId: Number(row.user_id), name: String(row.name), url: String(row.url), notifyEmail: String(row.notify_email),
      status: Number(row.status) as VaultData["certificates"][number]["status"], issuer: String(row.issuer),
      validFrom: row.valid_from === null ? null : Number(row.valid_from), expiresAt: row.expires_at === null ? null : Number(row.expires_at),
      fingerprint: String(row.fingerprint), checkedAt: row.checked_at === null ? null : Number(row.checked_at), checkError: String(row.check_error),
      createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
    })),
  };
}

export function saveCredential(input: CredentialInput, key: Buffer, userId: number, id?: number) {
  const old = id === undefined ? undefined : db().select().from(credentials).where(eq(credentials.id, id)).get();
  if (id !== undefined && (!old || old.userId !== userId)) throw new AppError("凭据不存在", 404);
  const cryptoRef = old?.cryptoRef ?? randomUUID();
  const previous: { password: string } = old ? JSON.parse(decrypt(old.encrypted, key, cryptoRef)) : { password: "" };
  const secret = { password: input.password ?? previous.password };
  const encrypted = encrypt(JSON.stringify(secret), key, cryptoRef);
  const values = {
    title: input.title, username: input.username, encrypted,
    hasPassword: !!secret.password, updatedAt: Date.now(),
  };
  if (old) {
    db().update(credentials).set(values).where(eq(credentials.id, old.id)).run();
    return old.id;
  }
  const created = db().insert(credentials).values({ ...values, userId, cryptoRef }).returning({ id: credentials.id }).get();
  return created!.id;
}
export function requireCredential(id: number, userId: number) {
  const row = db().select().from(credentials).where(and(eq(credentials.id, id), eq(credentials.userId, userId))).get();
  if (!row) throw new AppError("凭据不存在", 404);
  return row;
}
export function revealCredential(id: number, key: Buffer, userId: number, kind: "password") {
  const row = requireCredential(id, userId);
  if (kind !== "password") throw new AppError("操作无效");
  const secret: { password: string } = JSON.parse(decrypt(row.encrypted, key, row.cryptoRef));
  return { password: secret.password };
}
export function revealSiteTotp(id: number, key: Buffer, userId: number) {
  const site = requireSite(id, userId);
  if (!site.totpSecret) throw new AppError("这个站点未设置验证器");
  return generateTotp(decrypt(site.totpSecret, key, siteTotpContext(site.totpRef)));
}
const emptySiteLogin = { loginUsername: "", loginEncrypted: null as string | null, loginRef: "", hasLoginPassword: false };
function writeSiteLogin(username: string, password: string, key: Buffer, old?: typeof sites.$inferSelect) {
  if (!username && !password) return emptySiteLogin;
  const loginRef = old?.loginRef || randomUUID();
  return { loginUsername: username, loginEncrypted: encrypt(JSON.stringify({ password }), key, siteLoginContext(loginRef)), loginRef, hasLoginPassword: !!password };
}
function siteLoginForSave(input: SiteInput, key: Buffer, old: typeof sites.$inferSelect | undefined, credentialId: number | null, selected?: typeof credentials.$inferSelect) {
  if (input.credential) {
    const previous = old?.loginEncrypted ? (JSON.parse(decrypt(old.loginEncrypted, key, siteLoginContext(old.loginRef))) as { password: string }).password : "";
    return writeSiteLogin(input.credential.username, input.credential.password ?? previous, key, old);
  }
  if (selected && credentialId !== (old?.credentialId ?? null)) {
    const password = (JSON.parse(decrypt(selected.encrypted, key, selected.cryptoRef)) as { password: string }).password;
    return writeSiteLogin(selected.username, password, key, old);
  }
  return old ? { loginUsername: old.loginUsername, loginEncrypted: old.loginEncrypted, loginRef: old.loginRef, hasLoginPassword: old.hasLoginPassword } : emptySiteLogin;
}
export function revealSiteLogin(id: number, key: Buffer, userId: number) {
  const site = requireSite(id, userId);
  if (!site.loginUsername && !site.loginEncrypted) throw new AppError("这个站点未保存登录信息", 404);
  const password = site.loginEncrypted ? (JSON.parse(decrypt(site.loginEncrypted, key, siteLoginContext(site.loginRef))) as { password: string }).password : "";
  return { username: site.loginUsername, password };
}
export function saveSite(input: SiteInput, key: Buffer, userId: number, id?: number, accessPassword?: string | null) {
  return db().transaction(() => {
    if (input.categoryId) requireCategory(input.categoryId, userId);
    const old = id === undefined ? undefined : db().select().from(sites).where(eq(sites.id, id)).get();
    if (id !== undefined && (!old || old.userId !== userId)) throw new AppError("站点不存在", 404);
    if (old?.archivedAt != null) assertArchivedSiteOptions(input);
    if (input.pinned && !old?.pinned) requirePinCapacity(userId);
    const credentialId = input.newCredential ? saveCredential(input.newCredential, key, userId) : input.credentialId;
    const selectedCredential = credentialId ? requireCredential(credentialId, userId) : undefined;
    const login = siteLoginForSave(input, key, old, credentialId, selectedCredential);
    const totpRef = old?.totpRef || randomUUID();
    const normalized = input.totpSecret === undefined ? undefined : input.totpSecret.trim() ? normalizeTotpSecret(input.totpSecret) : "";
    const totpSecret = normalized === undefined ? old?.totpSecret ?? null : normalized ? encrypt(normalized, key, siteTotpContext(totpRef)) : null;
    const values = { name: input.name, description: input.description, categoryId: input.categoryId,
      links: input.links, tags: input.tags ?? old?.tags ?? [], pinned: input.pinned, monitor: input.monitor ?? old?.monitor ?? false, isPublic: input.isPublic ?? old?.isPublic ?? false, weigh: input.weigh ?? old?.weigh ?? 0,
      totpSecret, totpRef, hasTotp: !!totpSecret, ...login,
      accessPassword: accessPassword === undefined ? old?.accessPassword ?? null : accessPassword };
    if (old) {
      const changed = JSON.stringify(old.links) !== JSON.stringify(values.links);
      db().update(sites).set({ ...values, credentialId, updatedAt: Date.now(), ...(changed ? { status: 0 as const, checkedAt: null, checkError: "" } : {}) }).where(eq(sites.id, old.id)).run();
      if (normalized === "") db().update(sites).set({ totpSecret: null, hasTotp: false }).where(eq(sites.id, old.id)).run();
      return old.id;
    }
    const created = db().insert(sites).values({ ...values, credentialId, userId, createdAt: Date.now(), updatedAt: Date.now() }).returning({ id: sites.id }).get()!;
    if (values.weigh === 0) db().update(sites).set({ weigh: created.id }).where(eq(sites.id, created.id)).run();
    if (normalized === "") db().update(sites).set({ totpSecret: null, hasTotp: false }).where(eq(sites.id, created.id)).run();
    return created.id;
  }, { behavior: "immediate" });
}
function insertImportedSite(item: BitwardenPreparedSite, key: Buffer, userId: number) {
  const now = Date.now();
  const hasPassword = item.password.length > 0;
  const loginRef = hasPassword ? randomUUID() : "";
  const totpRef = randomUUID();
  const totpSecret = item.totpSecret ? encrypt(normalizeTotpSecret(item.totpSecret), key, siteTotpContext(totpRef)) : null;
  const loginEncrypted = hasPassword ? encrypt(JSON.stringify({ password: item.password }), key, siteLoginContext(loginRef)) : null;
  const created = db().insert(sites).values({
    userId, name: item.name, description: item.description, categoryId: null, credentialId: null, links: item.links, tags: [],
    pinned: false, isPublic: false, weigh: 0, totpSecret, totpRef, hasTotp: !!totpSecret, loginUsername: item.username,
    loginEncrypted, loginRef, hasLoginPassword: hasPassword, createdAt: now, updatedAt: now, status: 0, checkedAt: null, checkError: "",
  }).returning({ id: sites.id }).get()!;
  db().update(sites).set({ weigh: created.id }).where(eq(sites.id, created.id)).run();
  return created.id;
}
export function importBitwardenSites(userId: number, key: Uint8Array, prepared: BitwardenPreparedSite[]) {
  const owner = getUser(userId);
  if (!owner || owner.status !== 1) throw new AppError("请选择有效用户", 404);
  if (!prepared.length) throw new AppError("没有可导入的登录条目");
  const buffer = Buffer.from(key);
  try { return db().transaction(() => prepared.map((item) => insertImportedSite(item, buffer, userId)), { behavior: "immediate" }); }
  finally { buffer.fill(0); }
}
function exportLoginPassword(value: string) {
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "";
  const password = (parsed as { password?: unknown }).password;
  return typeof password === "string" ? password : "";
}
function readExportSite(row: typeof sites.$inferSelect, key: Buffer | null): BitwardenExportSite {
  const needsCipher = !!row.loginEncrypted || !!row.totpSecret;
  if (needsCipher && !key) throw new AppError(bitwardenExportKeyMessage, 409, "EXPORT_KEY_UNAVAILABLE");
  let password = "";
  let totp = "";
  if (needsCipher && key) {
    try {
      if (row.loginEncrypted) password = exportLoginPassword(decrypt(row.loginEncrypted, key, siteLoginContext(row.loginRef)));
      if (row.totpSecret) totp = decrypt(row.totpSecret, key, siteTotpContext(row.totpRef));
    } catch { throw new AppError(bitwardenExportDecryptError(row.name), 409); }
  }
  return { name: row.name, description: row.description, links: row.links, username: row.loginUsername, password, totp, createdAt: row.createdAt, updatedAt: row.updatedAt };
}
export function bitwardenExportNeedsKey(userId: number) {
  const row = db().select({ id: sites.id }).from(sites).where(and(eq(sites.userId, userId), sql`((${sites.loginEncrypted} is not null and ${sites.loginEncrypted} != '') or (${sites.totpSecret} is not null and ${sites.totpSecret} != ''))`)).limit(1).get();
  return !!row;
}
export function readBitwardenExportSites(userId: number, key: Uint8Array | null) {
  const buffer = key ? Buffer.from(key) : null;
  try { return db().select().from(sites).where(eq(sites.userId, userId)).all().sort(compareWeigh).map((row) => readExportSite(row, buffer)); }
  finally { buffer?.fill(0); }
}
export function requirePinCapacity(userId: number) {
  const count = db().select({ count: sql<number>`count(*)` }).from(sites).where(and(eq(sites.userId, userId), eq(sites.pinned, true))).get()!.count;
  if (count >= MAX_PINNED_SITES) throw new AppError(`每个用户最多置顶 ${MAX_PINNED_SITES} 个站点，请先取消其他置顶`, 409);
}
export function setSitePinned(id: number, pinned: boolean, userId: number) {
  return db().transaction((tx) => {
    const site = requireSite(id, userId);
    if (site.archivedAt !== null) assertArchivedSiteOptions({ pinned });
    if (pinned && !site.pinned) requirePinCapacity(userId);
    tx.update(sites).set({ pinned }).where(and(eq(sites.id, id), eq(sites.userId, userId))).run();
    return { id, pinned };
  }, { behavior: "immediate" });
}
export function assertArchivedSiteOptions({ pinned, isPublic }: { pinned?: boolean; isPublic?: boolean }) {
  if (pinned || isPublic) throw new AppError("请先取消归档，再置顶或公开站点", 409);
}
export function siteArchiveValues(archived: boolean, now: number) {
  return { archivedAt: archived ? now : null, pinned: false, isPublic: false,
    ...(archived ? {} : { status: 0 as const, checkedAt: null, checkError: "" }),
  };
}
export function setSiteArchived(id: number, archived: boolean, userId: number) {
  return db().transaction((tx) => {
    const site = requireSite(id, userId);
    if (archived === (site.archivedAt !== null)) return { id, archivedAt: site.archivedAt };
    const now = Date.now();
    const values = siteArchiveValues(archived, now);
    tx.update(sites).set({ ...values, updatedAt: now }).where(and(eq(sites.id, id), eq(sites.userId, userId))).run();
    return { id, archivedAt: values.archivedAt };
  }, { behavior: "immediate" });
}
export function requireCategory(id: number, userId: number) {
  const category = db().select().from(categories).where(and(eq(categories.id, id), eq(categories.userId, userId))).get();
  if (!category) throw new AppError("分类不存在", 404);
  return category;
}
function validateCategoryTree(rows: CategoryPosition[]) {
  const parents = new Map(rows.map((row) => [row.id, row.parentId]));
  if (parents.size !== rows.length) throw new AppError("分类不能重复");
  const levels = new Map<number, number>();
  for (const row of rows) {
    const chain = new Set<number>();
    let id: number | null = row.id;
    while (id !== null && !levels.has(id)) {
      if (!parents.has(id)) throw new AppError("上级分类不存在", 404);
      if (chain.has(id)) throw new AppError("分类不能设为自己或子分类的下级");
      chain.add(id); id = parents.get(id)!;
    }
    let level = id === null ? 0 : levels.get(id)!;
    for (const categoryId of [...chain].reverse()) {
      level++;
      if (level > MAX_CATEGORY_LEVELS) throw new AppError(`分类最多支持 ${MAX_CATEGORY_LEVELS} 级`);
      levels.set(categoryId, level);
    }
  }
}
export function saveCategory(input: CategoryInput, userId: number, id?: number) {
  return db().transaction((tx) => {
    const old = id === undefined ? undefined : requireCategory(id, userId);
    const parentId = input.parentId === undefined ? old?.parentId ?? null : input.parentId;
    if (parentId !== null) requireCategory(parentId, userId);
    const rows = tx.select().from(categories).where(eq(categories.userId, userId)).all();
    const values = { name: input.name, icon: input.icon ?? old?.icon ?? DEFAULT_CATEGORY_ICON, parentId, weigh: input.weigh ?? old?.weigh ?? 0 };
    if (old) {
      validateCategoryTree(rows.map((row) => row.id === old.id ? { ...row, parentId } : row));
      tx.update(categories).set(values).where(eq(categories.id, old.id)).run();
      return old.id;
    }
    if (!canReparentCategory(rows, undefined, parentId)) throw new AppError(`分类最多支持 ${MAX_CATEGORY_LEVELS} 级`);
    const created = tx.insert(categories).values({ ...values, userId }).returning({ id: categories.id }).get()!;
    if (values.weigh === 0) tx.update(categories).set({ weigh: created.id }).where(eq(categories.id, created.id)).run();
    return created.id;
  });
}
export function reorderCategories(rows: CategoryPosition[], userId: number) {
  return db().transaction((tx) => {
    const owned = tx.select().from(categories).where(eq(categories.userId, userId)).all();
    const ids = new Set(owned.map((row) => row.id));
    if (rows.some((row) => !ids.has(row.id) || (row.parentId !== null && !ids.has(row.parentId)))) throw new AppError("分类不存在", 404);
    if (new Set(rows.map((row) => row.id)).size !== rows.length) throw new AppError("分类不能重复");
    if (rows.length !== owned.length) throw new AppError("分类列表已变更，请刷新后重试", 409);
    validateCategoryTree(rows);
    // Clear old edges so a valid final tree never fails on an intermediate cycle.
    tx.update(categories).set({ parentId: null }).where(eq(categories.userId, userId)).run();
    for (const row of rows) tx.update(categories).set({ parentId: row.parentId, weigh: row.weigh }).where(eq(categories.id, row.id)).run();
    return tx.select().from(categories).where(eq(categories.userId, userId)).all().sort(compareWeigh);
  });
}
export function deleteCategory(id: number, userId: number) {
  return db().transaction((tx) => {
    const category = requireCategory(id, userId);
    tx.update(categories).set({ parentId: category.parentId }).where(and(eq(categories.parentId, id), eq(categories.userId, userId))).run();
    tx.delete(categories).where(eq(categories.id, id)).run();
  });
}
export function requireSite(id: number, userId: number) {
  const site = db().select().from(sites).where(and(eq(sites.id, id), eq(sites.userId, userId))).get();
  if (!site) throw new AppError("站点不存在", 404);
  return site;
}
export function recordSiteClick(id: number, url: string, userId: number) {
  return db().transaction((tx) => {
    const site = requireSite(id, userId);
    if (!site.links.includes(url)) throw new AppError("网址入口不存在", 404);
    const clickedAt = Date.now();
    tx.insert(siteClicks).values({ siteId: site.id, userId, linkLabel: new URL(url).hostname, url, clickedAt }).run();
    return tx.update(sites).set({ clickCount: sql`${sites.clickCount} + 1`, lastClickedAt: clickedAt })
      .where(eq(sites.id, id)).returning({ clickCount: sites.clickCount, lastClickedAt: sites.lastClickedAt }).get()!;
  });
}
export function getSiteClicks(id: number, userId: number) {
  requireSite(id, userId);
  return db().select({ ...getTableColumns(siteClicks), username: users.username }).from(siteClicks)
    .leftJoin(users, eq(siteClicks.userId, users.id)).where(eq(siteClicks.siteId, id))
    .orderBy(desc(siteClicks.clickedAt), desc(siteClicks.id)).limit(20).all();
}
export function exportVault(userId: number) {
  const user = getUser(userId); if (!user) throw new AppError("账号不存在", 401);
  return db().transaction(() => ({
    format: "mist-vault", version: 5, createdAt: new Date().toISOString(),
    account: { ...userProfile(user), authRef: user.authRef }, salt: user.salt, verifier: user.verifier,
    twoFactor: { encryptedSecret: user.totpSecret, lastStep: user.totpLastStep, recoveryCodes: user.recoveryCodes },
    ...(user.role === "admin" ? { siteSettings: getSiteSettings() } : {}),
    categories: db().select().from(categories).where(eq(categories.userId, userId)).all(),
    certificates: db().select().from(certificates).where(eq(certificates.userId, userId)).all(),
    siteClicks: db().select({ id: siteClicks.id, siteId: siteClicks.siteId, userId: siteClicks.userId, linkLabel: siteClicks.linkLabel, url: siteClicks.url, clickedAt: siteClicks.clickedAt })
      .from(siteClicks).innerJoin(sites, eq(siteClicks.siteId, sites.id)).where(eq(sites.userId, userId)).all(),
    sites: db().select().from(sites).where(eq(sites.userId, userId)).all(), credentials: db().select().from(credentials).where(eq(credentials.userId, userId)).all(),
  }));
}

export function requireCertificate(id: number, userId: number) {
  requireCertificateAccess(userId);
  const row = db().select().from(certificates).where(and(eq(certificates.id, id), eq(certificates.userId, userId))).get();
  if (!row) throw new AppError("证书不存在", 404);
  return row;
}
export function saveCertificate(input: CertificateInput, userId: number, id?: number) {
  requireCertificateAccess(userId);
  const old = id === undefined ? undefined : requireCertificate(id, userId);
  const now = Date.now();
  if (old) {
    db().update(certificates).set({ ...input, updatedAt: now, ...(old.url !== input.url ? {
      status: 0 as const, checkedAt: null, checkError: "", issuer: "", validFrom: null, expiresAt: null, fingerprint: "",
    } : {}) }).where(eq(certificates.id, old.id)).run();
    return old.id;
  }
  return db().insert(certificates).values({ ...input, userId, createdAt: now, updatedAt: now }).returning({ id: certificates.id }).get()!.id;
}
