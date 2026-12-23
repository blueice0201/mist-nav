import { NOTE_PASSWORD_MAX_LENGTH, type Note } from "./notes";
import type { Category, Certificate, Site, UserProfile } from "./types";
import { z } from "zod";
import { accountInfoInput, profileInput, spacePassword } from "./account";
import { siteInput, weighInput } from "./validation";
import { MAX_STORAGE_QUOTA_MB } from "./storage-quota";

export const adminSiteInput = z.object({
  name: siteInput.shape.name, description: siteInput.shape.description,
  categoryId: siteInput.shape.categoryId, links: siteInput.shape.links, tags: siteInput.shape.tags,
  pinned: z.boolean(), isPublic: z.boolean(), monitor: z.boolean().default(false), weigh: weighInput, archived: z.boolean().optional(),
  accessPassword: siteInput.shape.accessPassword,
}).strict();
export type AdminSiteInput = z.input<typeof adminSiteInput>;

export const adminUserInput = accountInfoInput.pick({ username: true, email: true }).extend({
  spaceName: profileInput.shape.spaceName,
  password: z.union([z.literal(""), spacePassword]).optional(),
  clearTwoFactor: z.boolean().optional(),
}).strict();
export const adminUserStatusInput = z.object({ status: z.union([z.literal(0), z.literal(1)]) }).strict();
export const adminStorageQuotaInput = z.object({
  storageQuotaMb: z.number({ error: "请输入空间容量（MB）" }).int("空间容量必须为整数").min(0, "空间容量不能小于 0 MB")
    .max(MAX_STORAGE_QUOTA_MB, `空间容量不能超过 ${MAX_STORAGE_QUOTA_MB} MB`),
}).strict();
export type AdminUserInput = z.infer<typeof adminUserInput>;

export const adminSections = ["users", "sites", "certificates", "notes"] as const;
export type AdminSection = (typeof adminSections)[number];
export const adminListTitles = { users: "用户列表", sites: "站点列表", certificates: "证书列表", notes: "笔记列表" } satisfies Record<AdminSection, string>;
export type AdminUser = UserProfile & {
  storageQuotaMb: number; storageUsedBytes: number;
  status: 0 | 1; createdAt: number; siteCount: number; publicSiteCount: number; categoryCount: number; certificateCount: number;
};
export type AdminSite = Site & { userId: number; ownerUsername: string; categoryName: string | null };
export type AdminSiteDetail = { site: AdminSite; categories: Category[] };
export type AdminCertificate = Certificate & { userId: number; ownerUsername: string; certificateAccess: UserProfile["certificateAccess"] };
export type AdminNote = {
  id: number; title: string; ownerUsername: string; bodyPreview: string; locked: boolean;
  attachmentCount: number | null; shareCount: number; createdAt: number; updatedAt: number; archivedAt: number | null;
};
export type AdminNoteDetail = Note & { ownerUsername: string };
export const adminNoteArchiveInput = z.strictObject({ archived: z.boolean() });
export const adminNoteArchiveFilter = z.enum(["active", "archived"]);
export type AdminNoteArchiveFilter = z.infer<typeof adminNoteArchiveFilter>;
export const adminNoteSortField = z.enum(["createdAt", "updatedAt"]);
export const adminNoteSortDirection = z.enum(["asc", "desc"]);
export type AdminNoteSortField = z.infer<typeof adminNoteSortField>;
export type AdminNoteSortDirection = z.infer<typeof adminNoteSortDirection>;
export type AdminNoteListOptions = {
  archive?: AdminNoteArchiveFilter; sort?: AdminNoteSortField; direction?: AdminNoteSortDirection;
};
export const adminNoteAccessInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("change"), accessPassword: z.string().min(1, "请输入新密码").max(NOTE_PASSWORD_MAX_LENGTH, `密码最多 ${NOTE_PASSWORD_MAX_LENGTH} 个字符`) }),
  z.strictObject({ action: z.literal("remove") }),
]);
export type AdminNoteAccessInput = z.infer<typeof adminNoteAccessInput>;

export const ADMIN_NOTE_PREVIEW_LENGTH = 180;
export function adminNotePreview(body: string) {
  const preview = Array.from(body.slice(0, (ADMIN_NOTE_PREVIEW_LENGTH + 1) * 2));
  return preview.length > ADMIN_NOTE_PREVIEW_LENGTH ? `${preview.slice(0, ADMIN_NOTE_PREVIEW_LENGTH).join("").trimEnd()}…` : body.trim();
}
export type AdminRow = AdminUser | AdminSite | AdminCertificate | AdminNote;
export type AdminList<T = AdminRow> = { items: T[]; total: number; page: number; pageSize: number };
