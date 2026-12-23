import { and, asc, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "./db";
import { attachments, categories, certificates, noteLinks, notes, sites, users } from "./schema";
import { AppError, clearEmailVerification, getUser, invalidateUserSessions, replaceUserPassword, userProfile } from "./auth";
import { ADMIN_NOTE_PREVIEW_LENGTH, adminNotePreview, adminSiteInput, type AdminNoteAccessInput, adminStorageQuotaInput, adminUserInput, adminUserStatusInput, type AdminSection, type AdminList, type AdminNote, type AdminNoteDetail, type AdminSiteDetail, type AdminSiteInput, type AdminUserInput } from "../lib/admin";
import { deleteManagedNote, listNoteAttachments, noteFields, readNoteAttachment } from "./notes";
import type { AdminNoteListOptions } from "../lib/admin";
import { makeNotePassword, noteAccessHint, noteAccessValue } from "./note-access";
import type { UserProfile } from "../lib/types";
import { effectiveNotesAccess, isNotesAccessLocked } from "../lib/notes";
import { assertArchivedSiteOptions, requireCategory, requirePinCapacity, siteArchiveValues } from "./repository";

export function requireAdmin(userId: number) {
  const user = getUser(userId);
  if (user?.role !== "admin" || user.status !== 1) throw new AppError("仅管理员可以访问管理数据", 403);
}
function requireManagedNote(actorId: number, id: number) {
  requireAdmin(actorId);
  const note = db().select({
    userId: notes.userId, ownerUsername: users.username, accessPassword: notes.accessPassword, accessHint: noteAccessHint, updatedAt: notes.updatedAt,
  }).from(notes)
    .innerJoin(users, eq(notes.userId, users.id)).where(eq(notes.id, id)).get();
  if (!note) throw new AppError("笔记不存在", 404);
  return note;
}
function readManagedNote(id: number, { userId, ownerUsername }: ReturnType<typeof requireManagedNote>): AdminNoteDetail {
  const note = db().select(noteFields).from(notes).where(and(eq(notes.id, id), eq(notes.userId, userId))).get();
  if (!note) throw new AppError("笔记不存在", 404);
  return { ...note, ownerUsername, locked: note.passwordMode !== null, attachments: listNoteAttachments(userId, id) };
}
export function getAdminNote(actorId: number, id: number): AdminNoteDetail {
  return db().transaction(() => readManagedNote(id, requireManagedNote(actorId, id)));
}
export function archiveAdminNote(actorId: number, id: number, archived: boolean) {
  requireAdmin(actorId);
  const updated = db().update(notes).set(archived
    ? { archivedAt: sql`coalesce(${notes.archivedAt}, ${Date.now()})`, pinned: false }
    : { archivedAt: null })
    .where(eq(notes.id, id)).returning({ archivedAt: notes.archivedAt, pinned: notes.pinned }).get();
  if (!updated) throw new AppError("笔记不存在", 404);
  return updated;
}
export function deleteAdminNote(actorId: number, id: number, authorize: () => void) {
  const { userId } = requireManagedNote(actorId, id);
  return deleteManagedNote(userId, id, () => { authorize(); requireAdmin(actorId); });
}
export function getAdminNoteAttachment(actorId: number, noteId: number, attachmentId: number) {
  return db().transaction(() => {
    const { userId } = requireManagedNote(actorId, noteId);
    return readNoteAttachment(userId, noteId, attachmentId);
  });
}
export async function updateAdminNoteAccess(actorId: number, id: number, input: AdminNoteAccessInput, authorize: () => void): Promise<AdminNoteDetail> {
  authorize();
  const previous = requireManagedNote(actorId, id);
  if (previous.accessPassword === null) throw new AppError("笔记未设置访问密码", 409);
  // A fresh verifier invalidates existing unlock grants without modifying owner sessions.
  const requirement = input.action === "change" ? await makeNotePassword(input.accessPassword) : null;
  authorize();
  return db().transaction((tx) => {
    const current = requireManagedNote(actorId, id);
    if (current.userId !== previous.userId || current.accessPassword !== previous.accessPassword) {
      throw new AppError("笔记密码已更改，请重新打开笔记后重试", 409);
    }
    // Advance the revision so an already-open owner editor cannot restore stale access settings.
    tx.update(notes).set({
      accessPassword: noteAccessValue(requirement, current.accessHint),
      updatedAt: Math.max(Date.now(), current.updatedAt + 1),
    }).where(and(eq(notes.id, id), eq(notes.userId, current.userId))).run();
    return readManagedNote(id, current);
  }, { behavior: "immediate" });
}
function requireManagedSite(actorId: number, id: number) {
  requireAdmin(actorId);
  const site = db().select().from(sites).where(eq(sites.id, id)).get();
  if (!site) throw new AppError("站点不存在", 404);
  return site;
}
export function getAdminSite(actorId: number, id: number): AdminSiteDetail {
  return db().transaction(() => {
    const { totpSecret, totpRef, loginEncrypted, loginRef, accessPassword, ...site } = requireManagedSite(actorId, id);
    void totpSecret; void totpRef; void loginEncrypted; void loginRef;
    const ownerCategories = db().select({ id: categories.id, name: categories.name, icon: categories.icon, parentId: categories.parentId, weigh: categories.weigh })
      .from(categories).where(eq(categories.userId, site.userId)).all();
    return { site: { ...site, hasAccessPassword: accessPassword !== null, ownerUsername: getUser(site.userId)!.username, categoryName: ownerCategories.find((category) => category.id === site.categoryId)?.name ?? null }, categories: ownerCategories };
  });
}
export function updateAdminSite(actorId: number, id: number, input: AdminSiteInput, storedAccessPassword?: string | null) {
  return db().transaction(() => {
    const old = requireManagedSite(actorId, id);
    const { archived, accessPassword: _plaintext, ...value } = adminSiteInput.parse(input);
    void _plaintext;
    if (value.categoryId !== null) requireCategory(value.categoryId, old.userId);
    const now = Date.now();
    const archiveValues = archived !== undefined && archived !== (old.archivedAt !== null) ? siteArchiveValues(archived, now) : null;
    const next = { ...value, ...archiveValues };
    if (old.archivedAt !== null && !archiveValues) assertArchivedSiteOptions(next);
    if (next.pinned && !old.pinned) requirePinCapacity(old.userId);
    const linksChanged = JSON.stringify(old.links) !== JSON.stringify(next.links);
    db().update(sites).set({ ...next, ...(storedAccessPassword !== undefined ? { accessPassword: storedAccessPassword } : {}), updatedAt: now, ...(linksChanged ? { status: 0 as const, checkedAt: null, checkError: "" } : {}) }).where(eq(sites.id, id)).run();
    return { id };
  }, { behavior: "immediate" });
}
export function deleteAdminSite(actorId: number, id: number) {
  return db().transaction(() => {
    requireManagedSite(actorId, id);
    db().delete(sites).where(eq(sites.id, id)).run();
    return { ok: true };
  }, { behavior: "immediate" });
}
function requireManagedUser(actorId: number, userId: number) {
  requireAdmin(actorId);
  if (userId === 1) throw new AppError("用户 ID 为 1 的账号不允许在后台编辑或更改状态，请在首页修改个人信息。", 403);
  const user = getUser(userId);
  if (!user) throw new AppError("用户不存在", 404);
  return user;
}
export async function updateAdminUser(actorId: number, userId: number, input: AdminUserInput, assertSession: () => void = () => {}) {
  requireManagedUser(actorId, userId);
  const value = adminUserInput.parse(input);
  const authorize = () => { assertSession(); requireManagedUser(actorId, userId); };
  const applyChanges = () => {
    authorize();
    const existing = db().select({ id: users.id }).from(users).where(eq(users.username, value.username)).get();
    if (existing && existing.id !== userId) throw new AppError("该账号已被使用，请换一个用户名", 409);
    db().update(users).set({
      username: value.username, email: value.email, spaceName: value.spaceName,
      ...(value.clearTwoFactor ? { totpSecret: null, totpLastStep: -1, recoveryCodes: [] } : {}),
    }).where(eq(users.id, userId)).run();
  };
  if (value.password) await replaceUserPassword(userId, value.password, { authorize, applyChanges });
  else {
    db().transaction(applyChanges);
    if (value.clearTwoFactor) invalidateUserSessions(userId);
  }
  clearEmailVerification(userId);
  return userProfile(getUser(userId)!);
}
export function setUserStatus(actorId: number, userId: number, status: 0 | 1) {
  requireManagedUser(actorId, userId);
  const value = adminUserStatusInput.parse({ status });
  db().update(users).set(value).where(eq(users.id, userId)).run();
  if (status === 0) invalidateUserSessions(userId);
  return { id: userId, status };
}
export function listAdmin(userId: number, section: AdminSection, query: { q: string; page: number } & AdminNoteListOptions) {
  requireAdmin(userId);
  const connection = db(); const pageSize = 10;
  const search = query.q.toLowerCase();
  return connection.transaction(() => {
    if (section === "notes") {
      const filter = and(sql`(instr(lower(${notes.title}), ${search}) > 0
        OR instr(lower(${users.username}), ${search}) > 0 OR CAST(${notes.id} AS TEXT) = ${search})`,
      query.archive === "active" ? isNull(notes.archivedAt) : query.archive === "archived" ? isNotNull(notes.archivedAt) : undefined);
      const total = connection.select({ total: sql<number>`count(*)` }).from(notes)
        .innerJoin(users, eq(notes.userId, users.id)).where(filter).get()!.total;
      const page = Math.min(query.page, Math.max(1, Math.ceil(total / pageSize)));
      const sortColumn = query.sort === "updatedAt" ? notes.updatedAt : notes.createdAt;
      const order = query.direction === "asc" ? asc : desc;
      const items = connection.select({
        id: notes.id, title: notes.title, ownerUsername: users.username, createdAt: notes.createdAt, updatedAt: notes.updatedAt, archivedAt: notes.archivedAt,
        locked: sql<number>`${notes.accessPassword} IS NOT NULL`,
        bodyPreview: sql<string>`CASE WHEN ${notes.accessPassword} IS NULL THEN substr(${notes.body}, 1, ${ADMIN_NOTE_PREVIEW_LENGTH + 1}) ELSE '' END`,
        attachmentCount: sql<number | null>`CASE WHEN ${notes.accessPassword} IS NULL THEN (SELECT count(*) FROM ${attachments}
          WHERE ${attachments.noteId} = ${notes.id} AND ${attachments.userId} = ${notes.userId}) ELSE NULL END`,
        shareCount: sql<number>`(SELECT count(*) FROM ${noteLinks} WHERE ${noteLinks.noteId} = ${notes.id})`,
      }).from(notes).innerJoin(users, eq(notes.userId, users.id)).where(filter)
        .orderBy(order(sortColumn), order(notes.id)).limit(pageSize).offset((page - 1) * pageSize).all()
        .map((note) => ({ ...note, locked: !!note.locked, bodyPreview: adminNotePreview(note.bodyPreview) }));
      return { items, total, page, pageSize } satisfies AdminList<AdminNote>;
    }
    const filter = section === "users"
      ? sql`instr(lower(${users.username} || ' ' || ${users.email} || ' ' || ${users.spaceName}), ${search}) > 0 OR CAST(${users.id} AS TEXT) = ${search}`
      : section === "sites"
        ? sql`instr(lower(${sites.name} || ' ' || ${sites.description} || ' ' || ${sites.links} || ' ' || ${sites.tags} || ' ' || ${users.username}), ${search}) > 0`
        : sql`instr(lower(${certificates.name} || ' ' || ${certificates.url} || ' ' || ${certificates.notifyEmail} || ' ' || ${users.username}), ${search}) > 0`;
    const countQuery = section === "users" ? connection.select({ total: sql<number>`count(*)` }).from(users).where(filter)
      : section === "sites" ? connection.select({ total: sql<number>`count(*)` }).from(sites).innerJoin(users, eq(sites.userId, users.id)).where(filter)
        : connection.select({ total: sql<number>`count(*)` }).from(certificates).innerJoin(users, eq(certificates.userId, users.id)).where(filter);
    const total = countQuery.get()!.total;
    const page = Math.min(query.page, Math.max(1, Math.ceil(total / pageSize))); const offset = (page - 1) * pageSize;
    if (section === "users") {
      const items = connection.select({
        id: users.id, username: users.username, email: users.email, status: users.status, role: users.role, certificateAccess: users.certificateAccess, notesAccess: users.notesAccess, siteQuickJump: users.siteQuickJump,
        spaceName: users.spaceName, spaceIcon: users.spaceIcon, spaceDescription: users.spaceDescription, createdAt: users.createdAt,
        storageQuotaMb: users.storageQuotaMb, storageUsedBytes: users.storageUsedBytes,
        twoFactorEnabled: sql<boolean>`${users.totpSecret} IS NOT NULL`.mapWith(Boolean),
        siteCount: sql<number>`(SELECT count(*) FROM sites WHERE sites.user_id = users.id)`,
        publicSiteCount: sql<number>`(SELECT count(*) FROM sites WHERE sites.user_id = users.id AND sites.is_public = 1 AND sites.archived_at IS NULL)`,
        categoryCount: sql<number>`(SELECT count(*) FROM categories WHERE categories.user_id = users.id)`,
        certificateCount: sql<number>`(SELECT count(*) FROM certificates WHERE certificates.user_id = users.id)`,
      }).from(users).where(filter).orderBy(desc(users.id)).limit(pageSize).offset(offset).all()
        .map((user) => ({ ...user, notesAccess: effectiveNotesAccess(user.id, user.notesAccess) }));
      return { items, total, page, pageSize };
    }
    if (section === "sites") {
      const items = connection.select({ site: sites, ownerUsername: users.username, categoryName: categories.name }).from(sites)
        .innerJoin(users, eq(sites.userId, users.id)).leftJoin(categories, eq(sites.categoryId, categories.id))
        .where(filter).orderBy(desc(sites.id)).limit(pageSize).offset(offset).all()
        .map(({ site: { totpSecret, totpRef, loginEncrypted, loginRef, accessPassword, ...site }, ...metadata }) => { void totpSecret; void totpRef; void loginEncrypted; void loginRef; return { ...site, ...metadata, hasAccessPassword: accessPassword !== null }; });
      return { items, total, page, pageSize };
    }
    const items = connection.select({ certificate: certificates, ownerUsername: users.username, certificateAccess: users.certificateAccess }).from(certificates)
      .innerJoin(users, eq(certificates.userId, users.id)).where(filter).orderBy(desc(certificates.id)).limit(pageSize).offset(offset).all()
      .map(({ certificate, ...metadata }) => ({ ...certificate, ...metadata }));
    return { items, total, page, pageSize };
  });
}
export function listImportUsers(actorId: number) {
  requireAdmin(actorId);
  return { users: db().select({ id: users.id, username: users.username, spaceName: users.spaceName }).from(users).where(eq(users.status, 1)).orderBy(users.id).limit(500).all() };
}
export function setStorageQuota(actorId: number, userId: number, storageQuotaMb: number) {
  return db().transaction(() => {
    requireAdmin(actorId);
    const value = adminStorageQuotaInput.parse({ storageQuotaMb });
    const result = db().update(users).set(value).where(eq(users.id, userId)).run();
    if (result.changes === 0) throw new AppError("用户不存在", 404);
    return { id: userId, ...value };
  }, { behavior: "immediate" });
}
export function setNotesAccess(actorId: number, userId: number, notesAccess: UserProfile["notesAccess"]) {
  requireAdmin(actorId);
  if (isNotesAccessLocked(userId)) throw new AppError("用户 ID 为 1 的账号已固定授权随手记，不允许修改。", 403);
  const updated = db().update(users).set({ notesAccess }).where(eq(users.id, userId)).returning({ id: users.id, notesAccess: users.notesAccess }).get();
  if (!updated) throw new AppError("用户不存在", 404);
  return updated;
}

export function setCertificateAccess(actorId: number, userId: number, certificateAccess: UserProfile["certificateAccess"]) {
  requireAdmin(actorId);
  if (!getUser(userId)) throw new AppError("用户不存在", 404);
  db().update(users).set({ certificateAccess }).where(eq(users.id, userId)).run();
  return { id: userId, certificateAccess };
}
