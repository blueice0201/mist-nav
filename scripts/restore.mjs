import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { z } from "zod";
import { createDatabaseSchema } from "../src/server/database-schema.ts";
import { siteTagsInput } from "../src/lib/site-tags.ts";
import { MAX_PINNED_SITES } from "../src/lib/site-limits.ts";
import { DEFAULT_STORAGE_QUOTA_MB, MAX_STORAGE_QUOTA_MB } from "../src/lib/storage-quota.ts";

// Offline recovery into a NEW file only. Existing vaults are never overwritten.
const [, , input, output] = process.argv;
if (!input || !output) { console.error("Usage: node scripts/restore.mjs <mist-backup.json> <new-vault.db>"); process.exit(1); }
const destination = resolve(output);
const recordId = z.union([z.string().min(1), z.number().int().positive()]);
const weigh = z.number().int().min(-2147483648).max(2147483647).default(0);
const categoryIcon = z.enum(["folder", "globe", "star", "bookmark", "briefcase", "code", "terminal", "palette", "image", "book-open", "graduation-cap", "lightbulb", "wrench", "server", "database", "cloud", "shield", "music", "video", "gamepad"]).default("folder");
const siteUrl = z.string().url().refine((value) => ["http:", "https:"].includes(new URL(value).protocol));
const siteLinks = z.array(z.union([siteUrl, z.object({ url: siteUrl }).transform((link) => link.url)])).min(1);
const encryptedValue = z.string().regex(/^v1\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/);
const credential = z.object({ id: recordId, cryptoRef: z.string().min(1).optional(), title: z.string(), username: z.string(), encrypted: encryptedValue, hasPassword: z.boolean(), hasTotp: z.boolean().default(false), updatedAt: z.number().int() });
const schema = z.object({
  format: z.literal("mist-vault"), version: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]), salt: z.string().regex(/^[a-f0-9]{64}$/), verifier: z.string().regex(/^[a-f0-9]{64}$/),
  account: z.object({ email: z.string().trim().max(320).refine((value) => !value || z.email().safeParse(value).success).default(""), siteQuickJump: z.boolean().default(false), certificateAccess: z.enum(["disabled", "enabled"]).optional(), id: z.union([z.string().min(1), z.number().int().positive()]).optional(), authRef: z.string().min(1).optional(), username: z.string().regex(/^[a-z0-9][a-z0-9_-]{2,31}$/), spaceName: z.string().trim().min(1).max(40), spaceIcon: z.string().min(1).max(66000), spaceDescription: z.string().trim().max(160).default("") }).optional(),
  twoFactor: z.object({ encryptedSecret: credential.shape.encrypted.nullable(), lastStep: z.number().int().min(-1), recoveryCodes: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(10) }).optional(),
  siteSettings: z.object({ title: z.string().trim().min(1).max(60), icon: z.string().max(66000), registration: z.string().max(120) }).optional(),
  categories: z.array(z.object({ id: recordId, name: z.string(), icon: categoryIcon, parentId: recordId.nullable().default(null), weigh })),
  credentials: z.array(credential),
  legacyCredentialTotp: z.array(z.object({ cryptoRef: z.string().min(1), encrypted: encryptedValue })).default([]),
  certificates: z.array(z.object({
    id: z.number().int().positive(), name: z.string().trim().min(1).max(80),
    url: z.string().url().refine((value) => { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password; }),
    notifyEmail: z.string().trim().max(320).refine((value) => !value || z.email().safeParse(value).success).default(""), status: z.union([z.literal(0), z.literal(1), z.literal(2)]).default(0),
    issuer: z.string().default(""), validFrom: z.number().nullable().default(null), expiresAt: z.number().nullable().default(null),
    fingerprint: z.string().default(""), checkedAt: z.number().nullable().default(null), checkError: z.string().default(""),
    createdAt: z.number().int(), updatedAt: z.number().int(),
  })).default([]),
  siteClicks: z.array(z.object({ id: z.number().int().positive(), siteId: recordId, userId: recordId.nullable().optional(), linkLabel: z.string(), url: z.string().url().refine((value) => ["http:", "https:"].includes(new URL(value).protocol)), clickedAt: z.number().int().nonnegative() })).default([]),
  sites: z.array(z.object({ id: recordId, name: z.string(), description: z.string(), categoryId: recordId.nullable(), credentialId: recordId.nullable(), isPublic: z.boolean().default(false), monitor: z.boolean().default(false), archivedAt: z.number().int().nonnegative().nullable().default(null), pinned: z.boolean(), createdAt: z.number().int(), updatedAt: z.number().int(), clickCount: z.number().int().nonnegative().default(0), lastClickedAt: z.number().int().nonnegative().nullable().default(null), weigh, status: z.union([z.literal(0), z.literal(1)]).default(0), checkedAt: z.number().int().nullable().default(null), checkError: z.string().default(""), links: siteLinks, tags: siteTagsInput.default([]), totpSecret: encryptedValue.nullable().default(null), totpRef: z.string().default(""), hasTotp: z.boolean().default(false), loginUsername: z.string().default(""), loginEncrypted: encryptedValue.nullable().default(null), loginRef: z.string().default(""), hasLoginPassword: z.boolean().default(false) })),
});
function databaseIds(rows, reindex = false) {
  const sequential = reindex || rows.some((row) => typeof row.id === "string");
  const ids = new Map(rows.map((row, index) => [row.id, sequential ? index + 1 : row.id]));
  if (ids.size !== rows.length) throw new Error("Backup contains duplicate record IDs");
  return ids;
}

let created = false;
try {
  const backup = schema.parse(JSON.parse(readFileSync(resolve(input), "utf8")));
  if (backup.version >= 2 && !backup.account) throw new Error("Account profile is required for v2+ backups");
  if (backup.version >= 3 && (!backup.account?.id || !backup.twoFactor)) throw new Error("Account identity and two-factor state are required for v3+ backups");
  if (backup.legacyCredentialTotp.length || backup.credentials.some((row) => row.hasTotp)) {
    throw new Error("Backup still contains shared credential authenticators. Restore and export it with the earlier application before using this version.");
  }
  const account = backup.account ?? { username: "admin", email: "", spaceName: "雾屿", spaceIcon: "mist", spaceDescription: "", siteQuickJump: false };
  if (!["mist", "orbit", "leaf", "star"].includes(account.spaceIcon)) {
    const icon = account.spaceIcon;
    if (!/^data:image\/(png|jpeg|webp|x-icon|vnd.microsoft.icon);base64,[A-Za-z0-9+/]+={0,2}$/.test(icon)) {
      const url = new URL(icon); if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid space icon");
    }
  }
  const categoryIds = databaseIds(backup.categories);
  const credentialIds = databaseIds(backup.credentials);
  const siteIds = databaseIds(backup.sites, true);
  const parents = new Map(backup.categories.map((item) => [item.id, item.parentId]));
  for (const category of backup.categories) {
    const chain = new Set(); let id = category.id;
    while (id !== null) {
      if (!parents.has(id)) throw new Error("Backup contains broken category parent references");
      if (chain.has(id)) throw new Error("Backup contains a category cycle");
      chain.add(id); id = parents.get(id);
    }
  }
  for (const site of backup.sites) {
    if ((site.categoryId !== null && !categoryIds.has(site.categoryId)) || (site.credentialId !== null && !credentialIds.has(site.credentialId))) throw new Error("Backup contains broken references");
    if (site.hasTotp !== !!site.totpSecret || (site.totpSecret && !site.totpRef)) throw new Error("Backup contains invalid site authenticators");
  }
  for (const click of backup.siteClicks) if (!siteIds.has(click.siteId)) throw new Error("Backup contains broken click references");
  const keptPins = new Set(backup.sites.filter((row) => row.pinned && row.archivedAt === null)
    .sort((a, b) => b.weigh - a.weigh || siteIds.get(a.id) - siteIds.get(b.id)).slice(0, MAX_PINNED_SITES).map((row) => row.id));

  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  const fd = openSync(destination, "wx", 0o600); created = true; closeSync(fd);
  const sqlite = new Database(destination, { fileMustExist: true });
  try {
    sqlite.pragma("foreign_keys = ON");
    sqlite.transaction(() => {
      createDatabaseSchema(sqlite, { maxPinnedSites: MAX_PINNED_SITES, defaultQuotaMb: DEFAULT_STORAGE_QUOTA_MB, maxQuotaMb: MAX_STORAGE_QUOTA_MB });
      const userId = typeof account.id === "number" ? account.id : 1;
      // Account-factor and credential encryption contexts retain their original identifiers.
      const authRef = account.authRef ?? (account.id === undefined ? randomUUID() : String(account.id));
      const factor = backup.version >= 3 ? backup.twoFactor : undefined;
      sqlite.prepare(`INSERT INTO users (id, username, email, salt, verifier, role, space_name, space_icon, space_description, auth_ref, created_at,
        certificate_access, site_quick_jump, totp_secret, totp_last_step, recovery_codes) VALUES (?, ?, ?, ?, ?, 'admin', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(userId, account.username, account.email, backup.salt, backup.verifier, account.spaceName, account.spaceIcon, account.spaceDescription,
          authRef, Date.now(), account.certificateAccess ?? "enabled", Number(account.siteQuickJump), factor?.encryptedSecret ?? null,
          factor?.lastStep ?? -1, JSON.stringify(factor?.recoveryCodes ?? []));
      if (backup.siteSettings) sqlite.prepare("INSERT INTO settings (key, value) VALUES ('site_settings', ?)")
        .run(JSON.stringify({ ...backup.siteSettings, registrationOpen: false }));
      const addCategory = sqlite.prepare("INSERT INTO categories (id, name, weigh, icon, user_id) VALUES (?, ?, ?, ?, ?)");
      const setParent = sqlite.prepare("UPDATE categories SET parent_id = ? WHERE id = ?");
      for (const row of backup.categories) addCategory.run(categoryIds.get(row.id), row.name, row.weigh, row.icon, userId);
      for (const row of backup.categories) if (row.parentId !== null) setParent.run(categoryIds.get(row.parentId), categoryIds.get(row.id));
      const addCredential = sqlite.prepare("INSERT INTO credentials (id, title, username, encrypted, crypto_ref, has_password, updated_at, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      for (const row of backup.credentials) addCredential.run(credentialIds.get(row.id), row.title, row.username, row.encrypted, row.cryptoRef ?? String(row.id), Number(row.hasPassword), row.updatedAt, userId);
      const addSite = sqlite.prepare(`INSERT INTO sites (id, name, description, category_id, credential_id, links, pinned, created_at, updated_at, click_count,
        last_clicked_at, weigh, status, checked_at, check_error, totp_secret, totp_ref, has_totp, is_public, monitor, archived_at, user_id, tags,
        login_username, login_encrypted, login_ref, has_login_password, access_password)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const row of backup.sites) addSite.run(siteIds.get(row.id), row.name, row.description, categoryIds.get(row.categoryId) ?? null,
        credentialIds.get(row.credentialId) ?? null, JSON.stringify(row.links), Number(keptPins.has(row.id)), row.createdAt, row.updatedAt,
        row.clickCount, row.lastClickedAt, row.weigh, row.status, row.checkedAt, row.checkError, row.totpSecret, row.totpRef, Number(row.hasTotp),
        Number(row.archivedAt === null && row.isPublic), Number(row.monitor), row.archivedAt, userId, JSON.stringify(row.tags),
        row.loginUsername, row.loginEncrypted, row.loginRef, Number(row.hasLoginPassword), row.accessPassword ?? null);
      const addClick = sqlite.prepare("INSERT INTO site_clicks (id, site_id, user_id, link_label, url, clicked_at) VALUES (?, ?, ?, ?, ?, ?)");
      for (const row of backup.siteClicks) {
        const ownClick = row.userId === undefined || (row.userId !== null && account.id !== undefined && String(row.userId) === String(account.id));
        addClick.run(row.id, siteIds.get(row.siteId), ownClick ? userId : null, row.linkLabel, row.url, row.clickedAt);
      }
      const addCertificate = sqlite.prepare(`INSERT INTO certificates (id, user_id, name, url, notify_email, status, issuer, valid_from,
        expires_at, fingerprint, checked_at, check_error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const row of backup.certificates) addCertificate.run(row.id, userId, row.name, row.url, row.notifyEmail, row.status, row.issuer,
        row.validFrom, row.expiresAt, row.fingerprint, row.checkedAt, row.checkError, row.createdAt, row.updatedAt);
    })();
  } finally { sqlite.close(); }
  console.log(`Backup restored. Set DATABASE_PATH to the new file. Log in as ${account.username} with the original password. Registration is closed.`);
} catch (error) {
  if (created) { try { unlinkSync(destination); } catch { /* Keep the original restore error. */ } }
  console.error(error?.code === "EEXIST" ? "Destination already exists. Choose a new database path." : error instanceof Error ? error.message : "Restore failed");
  process.exit(1);
}
