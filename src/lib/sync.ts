import { z } from "zod";
import { isCategoryIconId } from "./category-icons";
import { PRIVATE_ATTACHMENT_COUNT } from "./private-attachments";
import { siteTagsInput } from "./site-tags";
import { certificateInput, httpUrl, weighInput } from "./validation";

export const SYNC_FORMAT = "mist-remote-sync";
export const SYNC_VERSION = 4;
export const SYNC_SYSTEM_VERSION_HEADER = "x-mist-system-version";
export const SYNC_BODY_MAX_BYTES = 32 * 1024 * 1024;
export const SYNC_ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;
export const SYNC_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const syncTokenSchema = z.string().regex(SYNC_TOKEN_PATTERN, "同步密钥无效");
const syncOriginSchema = z.string().trim().min(1, "请填写站点地址").max(2048);
const syncHashSchema = z.string().regex(/^[a-f0-9]{64}$/, "同步内容无效");
const syncSealedSchema = z.string().regex(/^v1\.[A-Za-z0-9+/]+={0,2}\.[A-Za-z0-9+/]+={0,2}\.[A-Za-z0-9+/]+={0,2}\.[A-Za-z0-9+/]*={0,2}$/, "同步密文无效").max(20000);
const syncEnvelope = { sourceOrigin: syncOriginSchema, sourceId: z.number().int().positive(), targetUserId: z.number().int().positive(), contentHash: syncHashSchema };

export const syncCategoryItem = z.object({
  name: z.string().trim().min(1, "请填写分类名称").max(30),
  icon: z.string().refine(isCategoryIconId, "请选择预设分类图标"),
  parentRemoteId: z.number().int().positive().nullable(),
  weigh: weighInput,
}).strict();

export const syncSiteItem = z.object({
  name: z.string().trim().min(1, "请填写站点名称").max(80),
  description: z.string().trim().max(500),
  links: z.array(httpUrl).min(1, "至少添加一个网址").max(20),
  tags: siteTagsInput,
  pinned: z.boolean(),
  isPublic: z.boolean(),
  archived: z.boolean(),
  weigh: weighInput,
  categoryRemoteId: z.number().int().positive().nullable(),
  totpSecret: syncSealedSchema.nullable(),
}).strict();

export const syncNoteItem = z.object({
  body: z.string().max(500_000),
  pinned: z.boolean(),
  archived: z.boolean(),
  title: z.string().max(120).default(""),
  weigh: weighInput.default(0),
  attachments: z.array(z.object({
    name: z.string().trim().min(1).max(255),
    type: z.string().trim().min(1).max(200),
    data: z.string().min(1).max(30_000_000),
  }).strict()).max(PRIVATE_ATTACHMENT_COUNT),
}).strict();

export const syncIngestSchema = z.discriminatedUnion("module", [
  z.object({ module: z.literal("categories"), ...syncEnvelope, item: syncCategoryItem }).strict(),
  z.object({ module: z.literal("sites"), ...syncEnvelope, item: syncSiteItem }).strict(),
  z.object({ module: z.literal("certificates"), ...syncEnvelope, item: certificateInput }).strict(),
  z.object({ module: z.literal("notes"), ...syncEnvelope, item: syncNoteItem }).strict(),
]);

export const syncPresenceSchema = z.object({
  sourceOrigin: syncOriginSchema,
  module: z.enum(["categories", "sites", "certificates", "notes"]),
  sourceId: z.coerce.number().int().positive(),
  targetUserId: z.coerce.number().int().positive(),
}).strict();

export const syncPushSchema = z.object({
  targetUrl: z.string().trim().min(1, "请填写对方站点地址").max(2048),
  token: syncTokenSchema,
  sourceOrigin: syncOriginSchema,
  module: z.enum(["categories", "sites", "certificates", "notes"]),
  id: z.number().int().positive(),
  sourceUserId: z.number().int().positive().optional(),
  targetUserId: z.number().int().positive(),
}).strict();

export const syncConnectSchema = z.object({
  targetUrl: z.string().trim().min(1, "请填写对方站点地址").max(2048),
  token: syncTokenSchema,
}).strict();

export type SyncIngest = z.infer<typeof syncIngestSchema>;
export type SyncStatus = "created" | "updated" | "unchanged";
export type SyncState = "new" | "synced" | "changed";
export type SyncOwner = { id: number; username: string };
export type SyncTargetUser = { id: number; username: string; spaceName: string };
export type SyncUserList = { users: SyncTargetUser[] };
export type SyncCatalog = {
  users: SyncOwner[];
  categories: { id: number; userId: number; ownerUsername: string; name: string; parentId: number | null; icon: string; syncState?: SyncState }[];
  sites: { id: number; userId: number; ownerUsername: string; name: string; categoryId: number | null; hasCredential: boolean; hasTotp: boolean; archived: boolean; syncState?: SyncState }[];
  certificates: { id: number; userId: number; ownerUsername: string; name: string; url: string; syncState?: SyncState }[];
  notes: { id: number; userId: number; ownerUsername: string; preview: string; pinned: boolean; archived: boolean; locked: boolean; attachmentCount: number; syncState?: SyncState }[];
};
