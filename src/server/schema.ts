import { sql } from "drizzle-orm";
import { sqliteTable, text, integer, check, foreignKey, unique, primaryKey, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import type { CertificateStatus } from "../lib/types";
import { DEFAULT_CATEGORY_ICON, type CategoryIconId } from "../lib/category-icons";
import { DEFAULT_STORAGE_QUOTA_MB } from "../lib/storage-quota";

export const settings = sqliteTable("settings", { key: text("key").primaryKey(), value: text("value").notNull() });
export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  encryptedKey: text("encrypted_key").notNull(),
  lastSeen: integer("last_seen").notNull(),
  expiresAt: integer("expires_at").notNull(),
  pendingTwoFactor: text("pending_two_factor"),
  unlockedNotes: text("unlocked_notes"),
  createdAt: integer("created_at").notNull(),
});
export const emailVerifications = sqliteTable("email_verifications", {
  id: text("id").primaryKey(),
  userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  previousEmail: text("previous_email").notNull().default(""),
  codeHash: text("code_hash").notNull(),
  salt: text("salt").notNull(),
  challenge: text("challenge"),
  expiresAt: integer("expires_at").notNull(),
  retryAt: integer("retry_at").notNull(),
  attempts: integer("attempts").notNull().default(0),
  createdAt: integer("created_at").notNull(),
});
export const memos = sqliteTable("memos", {
  userId: integer("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  text: text("text").notNull().default(""), revision: integer("revision").notNull().default(0),
  synced: integer("synced", { mode: "boolean" }).notNull().default(false),
});
export const attachments = sqliteTable("attachments", {
  id: integer("id").primaryKey({ autoIncrement: true }), userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  scope: text("scope").notNull().default("memo"),
  name: text("name").notNull(), type: text("type").notNull(), size: integer("size").notNull(),
  position: integer("position").notNull().default(0), data: text("data").notNull(), storageKey: text("storage_key"), noteId: integer("note_id"),
}, (table) => [
  check("attachments_note_scope", sql`(${table.scope} = 'note') = (${table.noteId} IS NOT NULL)`),
  foreignKey({ columns: [table.noteId, table.userId], foreignColumns: [notes.id, notes.userId] }).onDelete("cascade"),
]);
export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }), username: text("username").notNull().unique(),
  email: text("email").notNull().default(""),
  status: integer("status").$type<0 | 1>().notNull().default(1),
  storageQuotaMb: integer("storage_quota_mb").notNull().default(DEFAULT_STORAGE_QUOTA_MB),
  storageUsedBytes: integer("storage_used_bytes").notNull().default(0),
  salt: text("salt").notNull(), verifier: text("verifier").notNull(),
  passwordResetKey: text("password_reset_key").notNull().default(""),
  role: text("role").$type<"admin" | "user">().notNull(),
  certificateAccess: text("certificate_access", { enum: ["disabled", "enabled"] }).notNull().default("disabled"),
  notesAccess: text("notes_access", { enum: ["disabled", "enabled"] }).notNull().default("disabled"),
  siteQuickJump: integer("site_quick_jump", { mode: "boolean" }).notNull().default(false),
  spaceName: text("space_name").notNull(), spaceIcon: text("space_icon").notNull(), spaceDescription: text("space_description").notNull(),
  authRef: text("auth_ref").notNull(),
  totpSecret: text("totp_secret"), totpLastStep: integer("totp_last_step").notNull().default(-1),
  recoveryCodes: text("recovery_codes", { mode: "json" }).$type<string[]>().notNull().default([]),
  failures: integer("failures").notNull().default(0), lockedUntil: integer("locked_until").notNull().default(0), createdAt: integer("created_at").notNull(),
});
export const noteLinks = sqliteTable("note_links", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  noteId: integer("note_id").notNull(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  token: text("token").notNull().unique(),
  expiresAt: integer("expires_at"),
  accessPassword: text("access_password"),
  createdAt: integer("created_at").notNull(),
  visitCount: integer("visit_count").notNull().default(0),
  visitorCount: integer("visitor_count").notNull().default(0),
}, (table) => [
  foreignKey({ columns: [table.noteId, table.userId], foreignColumns: [notes.id, notes.userId] }).onDelete("cascade"),
]);
export const notes = sqliteTable("notes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  body: text("body").notNull(), title: text("title").notNull().default(""), weigh: integer("weigh").notNull().default(0),
  createdAt: integer("created_at").notNull(), updatedAt: integer("updated_at").notNull(),
  pinned: integer("pinned", { mode: "boolean" }).notNull().default(false), archivedAt: integer("archived_at"),
  accessPassword: text("access_password"),
}, (table) => [unique().on(table.id, table.userId)]);
export const categories = sqliteTable("categories", {
  id: integer("id").primaryKey({ autoIncrement: true }), name: text("name").notNull(),
  icon: text("icon").$type<CategoryIconId>().notNull().default(DEFAULT_CATEGORY_ICON),
  parentId: integer("parent_id").references((): AnySQLiteColumn => categories.id, { onDelete: "set null" }),
  weigh: integer("weigh").notNull().default(0),
  userId: integer("user_id").notNull().references(() => users.id),
});
export const credentials = sqliteTable("credentials", {
  id: integer("id").primaryKey({ autoIncrement: true }), title: text("title").notNull(), username: text("username").notNull(),
  encrypted: text("encrypted").notNull(), cryptoRef: text("crypto_ref").notNull(), hasPassword: integer("has_password", { mode: "boolean" }).notNull(),
  updatedAt: integer("updated_at").notNull(),
  userId: integer("user_id").notNull().references(() => users.id),
});
export const sites = sqliteTable("sites", {
  id: integer("id").primaryKey({ autoIncrement: true }), name: text("name").notNull(), description: text("description").notNull(),
  categoryId: integer("category_id").references(() => categories.id, { onDelete: "set null" }),
  credentialId: integer("credential_id").references(() => credentials.id, { onDelete: "set null" }),
  links: text("links", { mode: "json" }).$type<string[]>().notNull(),
  tags: text("tags", { mode: "json" }).$type<string[]>().notNull().default([]),
  isPublic: integer("is_public", { mode: "boolean" }).notNull().default(false),
  archivedAt: integer("archived_at"),
  accessPassword: text("access_password"),
  totpSecret: text("totp_secret"), totpRef: text("totp_ref").notNull().default(""),
  hasTotp: integer("has_totp", { mode: "boolean" }).notNull().default(false),
  loginUsername: text("login_username").notNull().default(""),
  loginEncrypted: text("login_encrypted"),
  loginRef: text("login_ref").notNull().default(""),
  hasLoginPassword: integer("has_login_password", { mode: "boolean" }).notNull().default(false),
  pinned: integer("pinned", { mode: "boolean" }).notNull(),
  createdAt: integer("created_at").notNull(), updatedAt: integer("updated_at").notNull(),
  clickCount: integer("click_count").notNull().default(0), lastClickedAt: integer("last_clicked_at"),
  status: integer("status").$type<0 | 1>().notNull().default(0), checkedAt: integer("checked_at"), checkError: text("check_error").notNull().default(""),
  monitor: integer("monitor", { mode: "boolean" }).notNull().default(false),
  weigh: integer("weigh").notNull().default(0),
  userId: integer("user_id").notNull().references(() => users.id),
});
export const siteClicks = sqliteTable("site_clicks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  siteId: integer("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  linkLabel: text("link_label").notNull(), url: text("url").notNull(),
  clickedAt: integer("clicked_at").notNull(),
});

export const certificates = sqliteTable("certificates", {
  id: integer("id").primaryKey({ autoIncrement: true }), userId: integer("user_id").notNull().references(() => users.id),
  name: text("name").notNull(), url: text("url").notNull(), notifyEmail: text("notify_email").notNull(),
  status: integer("status").$type<CertificateStatus>().notNull().default(0), issuer: text("issuer").notNull().default(""),
  validFrom: integer("valid_from"), expiresAt: integer("expires_at"), fingerprint: text("fingerprint").notNull().default(""),
  checkedAt: integer("checked_at"), checkError: text("check_error").notNull().default(""),
  createdAt: integer("created_at").notNull(), updatedAt: integer("updated_at").notNull(),
});
export const certificateNotifications = sqliteTable("certificate_notifications", {
  key: text("key").primaryKey(), certificateId: integer("certificate_id").notNull().references(() => certificates.id, { onDelete: "cascade" }),
  sentAt: integer("sent_at").notNull(),
});
export const monitorLocks = sqliteTable("monitor_locks", {
  name: text("name").primaryKey(), token: text("token").notNull(), expiresAt: integer("expires_at").notNull(),
});
export const syncLinks = sqliteTable("sync_links", {
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  targetUserId: integer("target_user_id").notNull().default(0),
  peer: text("peer").notNull(),
  direction: text("direction").notNull(),
  module: text("module").notNull(),
  localId: integer("local_id").notNull(),
  peerId: integer("peer_id").notNull(),
  contentHash: text("content_hash").notNull(),
  syncedAt: integer("synced_at").notNull(),
}, (table) => [
  primaryKey({ columns: [table.userId, table.targetUserId, table.peer, table.direction, table.module, table.localId] }),
  unique("sync_links_peer_item").on(table.userId, table.targetUserId, table.peer, table.direction, table.module, table.peerId),
]);

