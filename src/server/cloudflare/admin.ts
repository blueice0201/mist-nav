import { AppError, adminResetPassword, getUser, requireAdmin, userProfile } from "./auth";
import { cloudflareDatabase } from "./db";
import { adminNotePreview, adminSections, type AdminList, type AdminNote, type AdminNoteListOptions, type AdminSection } from "../../lib/admin";
import { deleteManagedNote, makeNotePassword, getNote } from "./notes";

function rowSite(row: Record<string, unknown>) {
  return { id: Number(row.id), name: String(row.name), description: String(row.description ?? ""), categoryId: row.category_id == null ? null : Number(row.category_id), credentialId: row.credential_id == null ? null : Number(row.credential_id), links: typeof row.links === "string" ? JSON.parse(row.links) : [], tags: typeof row.tags === "string" ? JSON.parse(row.tags) : [], isPublic: !!row.is_public, monitor: Number(row.monitor) === 1, archivedAt: row.archived_at == null ? null : Number(row.archived_at), hasTotp: !!row.has_totp, loginUsername: row.login_username == null ? "" : String(row.login_username), hasLoginPassword: !!row.has_login_password, hasAccessPassword: !!row.access_password, pinned: !!row.pinned, createdAt: Number(row.created_at), updatedAt: Number(row.updated_at), clickCount: Number(row.click_count ?? 0), lastClickedAt: row.last_clicked_at == null ? null : Number(row.last_clicked_at), status: Number(row.status ?? 0), checkedAt: row.checked_at == null ? null : Number(row.checked_at), checkError: String(row.check_error ?? ""), weigh: Number(row.weigh ?? 0) };
}
export async function listImportUsers(actorId: number) {
  await requireAdmin(actorId);
  const rows = await (await cloudflareDatabase()).query<Record<string, unknown>>("SELECT id, username, space_name AS spaceName FROM users WHERE status = 1 ORDER BY id ASC LIMIT 500");
  return { users: rows.map((row) => ({ id: Number(row.id), username: String(row.username), spaceName: String(row.spaceName ?? "") })) };
}
export async function listAdmin(actorId: number, section: AdminSection, query: { q?: string; page?: number } & AdminNoteListOptions) {
  await requireAdmin(actorId); if (!adminSections.includes(section)) throw new AppError("管理栏目不存在", 404);
  const database = await cloudflareDatabase(); const pageSize = 10; const page = Math.max(1, query.page ?? 1);
  const search = (query.q ?? "").trim().toLowerCase(); const term = `%${search}%`;
  if (section === "users") {
    const rows = await database.query<Record<string, unknown>>("SELECT u.*, (SELECT COUNT(*) FROM sites s WHERE s.user_id=u.id) site_count, (SELECT COUNT(*) FROM sites s WHERE s.user_id=u.id AND s.is_public=1 AND s.archived_at IS NULL) public_site_count, (SELECT COUNT(*) FROM categories c WHERE c.user_id=u.id) category_count, (SELECT COUNT(*) FROM certificates c WHERE c.user_id=u.id) certificate_count FROM users u WHERE lower(u.username||' '||u.email||' '||u.space_name) LIKE ? OR CAST(u.id AS TEXT)=? ORDER BY u.id DESC", [term, query.q ?? ""]);
    return { items: rows.slice((page - 1) * pageSize, page * pageSize).map((row) => ({ id: Number(row.id), username: String(row.username), email: String(row.email ?? ""), status: Number(row.status), role: row.role, certificateAccess: row.certificate_access, notesAccess: row.notes_access, siteQuickJump: !!row.site_quick_jump, spaceName: String(row.space_name), spaceIcon: String(row.space_icon), spaceDescription: String(row.space_description), twoFactorEnabled: !!row.totp_secret, createdAt: Number(row.created_at), storageQuotaMb: Number(row.storage_quota_mb), storageUsedBytes: Number(row.storage_used_bytes), siteCount: Number(row.site_count), publicSiteCount: Number(row.public_site_count), categoryCount: Number(row.category_count), certificateCount: Number(row.certificate_count) })), total: rows.length, page, pageSize };
  }
  if (section === "sites") {
    const rows = await database.query<Record<string, unknown>>("SELECT s.*,u.username owner_username,c.name category_name FROM sites s JOIN users u ON u.id=s.user_id LEFT JOIN categories c ON c.id=s.category_id WHERE lower(s.name||' '||s.description||' '||s.links||' '||s.tags||' '||u.username) LIKE ? ORDER BY s.id DESC", [term]);
    return { items: rows.slice((page - 1) * pageSize, page * pageSize).map((row) => ({ ...rowSite(row), userId: Number(row.user_id), ownerUsername: String(row.owner_username), categoryName: row.category_name == null ? null : String(row.category_name) })), total: rows.length, page, pageSize };
  }
  if (section === "certificates") {
    const rows = await database.query<Record<string, unknown>>("SELECT c.*,u.username owner_username,u.certificate_access FROM certificates c JOIN users u ON u.id=c.user_id WHERE lower(c.name||' '||c.url||' '||c.notify_email||' '||u.username) LIKE ? ORDER BY c.id DESC", [term]);
    return { items: rows.slice((page - 1) * pageSize, page * pageSize).map((row) => ({ ...row, id: Number(row.id), userId: Number(row.user_id), ownerUsername: String(row.owner_username), certificateAccess: row.certificate_access, status: Number(row.status), createdAt: Number(row.created_at), updatedAt: Number(row.updated_at), checkedAt: row.checked_at == null ? null : Number(row.checked_at), validFrom: row.valid_from == null ? null : Number(row.valid_from), expiresAt: row.expires_at == null ? null : Number(row.expires_at) })), total: rows.length, page, pageSize };
  }
  const noteFilter = `
    FROM notes n JOIN users u ON u.id = n.user_id
    WHERE (lower(n.body || ' ' || u.username) LIKE ? OR instr(lower(n.title), ?) > 0 OR CAST(n.id AS TEXT) = ?)
      AND CASE ? WHEN 'active' THEN n.archived_at IS NULL WHEN 'archived' THEN n.archived_at IS NOT NULL ELSE 1 END`;
  const params = [term, search, search, query.archive ?? null];
  const total = Number((await database.first<{ total: number }>(`SELECT COUNT(*) AS total ${noteFilter}`, params))?.total ?? 0);
  const currentPage = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
  const sortColumn = query.sort === "updatedAt" ? "n.updated_at" : "n.created_at";
  const direction = query.direction === "asc" ? "ASC" : "DESC";
  const rows = await database.query<Record<string, unknown>>(`
    SELECT n.*, u.username owner_username,
      (SELECT COUNT(*) FROM attachments a WHERE a.note_id = n.id) attachment_count,
      (SELECT COUNT(*) FROM note_links nl WHERE nl.note_id = n.id) share_count
    ${noteFilter}
    ORDER BY ${sortColumn} ${direction}, n.id ${direction} LIMIT ? OFFSET ?`, [...params, pageSize, (currentPage - 1) * pageSize]);
  const items = rows.map((row) => ({
    id: Number(row.id), title: String(row.title ?? ""), ownerUsername: String(row.owner_username),
    bodyPreview: row.access_password ? "" : adminNotePreview(String(row.body)),
    locked: !!row.access_password, attachmentCount: row.access_password ? null : Number(row.attachment_count ?? 0),
    shareCount: Number(row.share_count),
    createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
    archivedAt: row.archived_at == null ? null : Number(row.archived_at),
  }));
  return { items, total, page: currentPage, pageSize } satisfies AdminList<AdminNote>;
}
export async function getAdminSite(actorId: number, id: number) { await requireAdmin(actorId); const row = await (await cloudflareDatabase()).first<Record<string, unknown>>("SELECT s.*,u.username owner_username,c.name category_name FROM sites s JOIN users u ON u.id=s.user_id LEFT JOIN categories c ON c.id=s.category_id WHERE s.id=?", [id]); if (!row) throw new AppError("站点不存在", 404); const categories = await (await cloudflareDatabase()).query("SELECT id,name,icon,parent_id parentId,weigh FROM categories WHERE user_id=?", [row.user_id]); return { site: { ...rowSite(row), userId: Number(row.user_id), ownerUsername: String(row.owner_username), categoryName: row.category_name == null ? null : String(row.category_name) }, categories };
}
export async function updateAdminSite(actorId: number, id: number, input: Record<string, unknown>, storedAccessPassword?: string | null) { const detail = await getAdminSite(actorId, id); const database = await cloudflareDatabase(); const value = input as { name:string; description:string; categoryId:number|null; links:string[]; tags:string[]; pinned:boolean; isPublic:boolean; monitor:boolean; weigh?:number; archived?:boolean }; if (value.categoryId !== null) { const category = await database.first("SELECT id FROM categories WHERE id=? AND user_id=?", [value.categoryId, detail.site.userId]); if (!category) throw new AppError("分类不存在", 404); } const accessFields = [value.name, value.description, value.categoryId, JSON.stringify(value.links), JSON.stringify(value.tags ?? []), value.pinned ? 1 : 0, value.isPublic ? 1 : 0, value.monitor ? 1 : 0, value.weigh ?? detail.site.weigh, Date.now()]; if (storedAccessPassword !== undefined) accessFields.push(storedAccessPassword); accessFields.push(id); await database.execute(`UPDATE sites SET name=?,description=?,category_id=?,links=?,tags=?,pinned=?,is_public=?,monitor=?,weigh=?,updated_at=?${storedAccessPassword !== undefined ? ",access_password=?" : ""} WHERE id=?`, accessFields); return { id };
}
export async function deleteAdminSite(actorId:number,id:number){await requireAdmin(actorId);const result=await (await cloudflareDatabase()).execute("DELETE FROM sites WHERE id=?",[id]);if(!result.changes)throw new AppError("站点不存在",404);return {ok:true};}
export async function getAdminNote(actorId:number,id:number){await requireAdmin(actorId);const row=await (await cloudflareDatabase()).first<Record<string,unknown>>("SELECT n.*,u.username owner_username FROM notes n JOIN users u ON u.id=n.user_id WHERE n.id=?",[id]);if(!row)throw new AppError("笔记不存在",404);const ownerId=Number(row.user_id);const detail=await getNote(ownerId,id,{userId:ownerId,key:new Uint8Array(32),lastSeen:Date.now(),expiresAt:Date.now()+1,token:"admin"},true);return {...detail,ownerUsername:String(row.owner_username)};}
export async function getAdminNoteAttachment(actorId:number,noteId:number,attachmentId:number){await requireAdmin(actorId);const row=await (await cloudflareDatabase()).first<Record<string,unknown>>("SELECT a.* FROM attachments a JOIN notes n ON n.id=a.note_id WHERE a.id=? AND a.note_id=?",[attachmentId,noteId]);if(!row)throw new AppError("附件不存在",404);return row;}
export async function archiveAdminNote(actorId: number, id: number, archived: boolean) {
  await requireAdmin(actorId);
  const database = await cloudflareDatabase();
  const updated = await database.first<{ archived_at: number | null; pinned: number }>(`
    UPDATE notes SET archived_at = CASE WHEN ? THEN coalesce(archived_at, ?) ELSE NULL END,
      pinned = CASE WHEN ? THEN 0 ELSE pinned END WHERE id = ? RETURNING archived_at, pinned`,
  [Number(archived), Date.now(), Number(archived), id]);
  if (!updated) throw new AppError("笔记不存在", 404);
  return { archivedAt: updated.archived_at, pinned: !!updated.pinned };
}
export async function deleteAdminNote(actorId: number, id: number) {
  await requireAdmin(actorId);
  const note = await (await cloudflareDatabase()).first<{ user_id: number }>("SELECT user_id FROM notes WHERE id = ?", [id]);
  if (!note) throw new AppError("笔记不存在", 404);
  return deleteManagedNote(note.user_id, id);
}
export async function updateAdminNoteAccess(actorId:number,id:number,input:{action:"change"|"remove";accessPassword?:string}){await requireAdmin(actorId);const row=await (await cloudflareDatabase()).first<Record<string,unknown>>("SELECT access_password FROM notes WHERE id=?",[id]);if(!row)throw new AppError("笔记不存在",404);if(row.access_password==null)throw new AppError("笔记未设置访问密码",409);const access=input.action==="remove"?null:await makeNotePassword(input.accessPassword);await (await cloudflareDatabase()).execute("UPDATE notes SET access_password=?,updated_at=? WHERE id=?",[access,Date.now(),id]);return getAdminNote(actorId,id);}
export async function setUserStatus(actorId:number,userId:number,status:number){await requireAdmin(actorId);if(userId===1)throw new AppError("不允许修改管理员状态",403);const result=await (await cloudflareDatabase()).execute("UPDATE users SET status=? WHERE id=?",[status,userId]);if(!result.changes)throw new AppError("用户不存在",404);if(status===0)await (await cloudflareDatabase()).execute("DELETE FROM sessions WHERE user_id=?",[userId]);return {id:userId,status};}
export async function setStorageQuota(actorId:number,userId:number,quota:number){await requireAdmin(actorId);const result=await (await cloudflareDatabase()).execute("UPDATE users SET storage_quota_mb=? WHERE id=?",[quota,userId]);if(!result.changes)throw new AppError("用户不存在",404);return {id:userId,storageQuotaMb:quota};}
export async function setNotesAccess(actorId:number,userId:number,value:"enabled"|"disabled"){await requireAdmin(actorId);if(userId===1)throw new AppError("用户 ID 为 1 的账号已固定授权随手记，不允许修改。",403);const result=await (await cloudflareDatabase()).execute("UPDATE users SET notes_access=? WHERE id=?",[value,userId]);if(!result.changes)throw new AppError("用户不存在",404);return {id:userId,notesAccess:value};}
export async function setCertificateAccess(actorId:number,userId:number,value:"enabled"|"disabled"){await requireAdmin(actorId);const result=await (await cloudflareDatabase()).execute("UPDATE users SET certificate_access=? WHERE id=?",[value,userId]);if(!result.changes)throw new AppError("用户不存在",404);return {id:userId,certificateAccess:value};}
export async function updateAdminUser(actorId:number,userId:number,input:Record<string,unknown>){await requireAdmin(actorId);if(userId===1 && input.username!=="admin")throw new AppError("不允许修改根账号",403);const value=input as {username:string;email:string;spaceName:string;password?:string;clearTwoFactor?:boolean};const result=await (await cloudflareDatabase()).execute("UPDATE users SET username=?,email=?,space_name=? WHERE id=?",[value.username,value.email,value.spaceName,userId]);if(!result.changes)throw new AppError("用户不存在",404);if(value.password) await adminResetPassword(userId,value.password);if(value.clearTwoFactor) await (await cloudflareDatabase()).execute("UPDATE users SET totp_secret=NULL,totp_last_step=-1,recovery_codes='[]' WHERE id=?",[userId]);const user=await getUser(userId);return user?userProfile(user):{};}
