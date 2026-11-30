import { z } from "zod";
import { httpUrl, normalizeTotpSecret } from "./validation";

export const BITWARDEN_IMPORT_MAX_BYTES = 8 * 1024 * 1024;
export const BITWARDEN_IMPORT_MAX_ITEMS = 5000;
const NAME_LIMIT = 80;
const NOTES_LIMIT = 500;
const USERNAME_LIMIT = 320;
const PASSWORD_LIMIT = 4096;
const LINK_LIMIT = 20;

export const bitwardenImportRequest = z.object({
  userId: z.number().int().positive("请选择用户"),
  commit: z.boolean().optional().default(false),
  document: z.unknown(),
}).strict();

export type BitwardenImportUser = { id: number; username: string; spaceName: string };
export type BitwardenCreatedItem = {
  name: string;
  username: string;
  description: string;
  links: string[];
  hasPassword: boolean;
  totp: "saved" | "empty";
  warnings: string[];
};
export type BitwardenSkippedItem = { name: string; reason: string };
export type BitwardenPreview = {
  created: BitwardenCreatedItem[];
  skipped: BitwardenSkippedItem[];
  needsAccountKey: boolean;
};
export type BitwardenPreparedSite = {
  name: string;
  description: string;
  links: string[];
  username: string;
  password: string;
  totpSecret: string;
};
export type BitwardenParseResult = { ok: true; preview: BitwardenPreview; sites: BitwardenPreparedSite[] } | { ok: false; error: string };

export function bitwardenImportBlock(preview: BitwardenPreview, hasAccountKey: boolean) {
  if (!preview.created.length) return "没有可导入的登录条目";
  if (preview.needsAccountKey && !hasAccountKey) return "所选用户还不能保存加密内容，请该用户成功登录一次后再导入。";
  return null;
}

function displayName(value: unknown) {
  if (!value || typeof value !== "object") return "未命名条目";
  const name = (value as { name?: unknown }).name;
  if (typeof name !== "string" || !name.trim()) return "未命名条目";
  return name.trim().slice(0, NAME_LIMIT);
}

function typeReason(type: unknown) {
  if (type === 2) return "不导入安全笔记";
  if (type === 3) return "不导入银行卡";
  if (type === 4) return "不导入身份";
  if (type === 5) return "不导入 SSH 密钥";
  return "不导入此类型";
}

function collectLinks(login: Record<string, unknown>, warnings: string[]) {
  const source = Array.isArray(login.uris) ? login.uris : [];
  const links: string[] = [];
  let nonHttp = 0;
  let withUser = 0;
  let invalid = 0;
  let extra = 0;
  for (const entry of source) {
    const raw = typeof entry === "string" ? entry : entry && typeof entry === "object" && typeof (entry as { uri?: unknown }).uri === "string" ? (entry as { uri: string }).uri : "";
    const trimmed = raw.trim();
    if (!trimmed) { invalid += 1; continue; }
    let url: URL;
    try { url = new URL(trimmed); } catch { invalid += 1; continue; }
    if (url.username || url.password) { withUser += 1; continue; }
    if (url.protocol !== "http:" && url.protocol !== "https:") { nonHttp += 1; continue; }
    const parsed = httpUrl.safeParse(trimmed);
    if (!parsed.success) { invalid += 1; continue; }
    if (links.length >= LINK_LIMIT) { extra += 1; continue; }
    if (!links.includes(parsed.data)) links.push(parsed.data);
  }
  if (nonHttp) warnings.push(`已忽略 ${nonHttp} 个非 HTTP / HTTPS 网址`);
  if (withUser) warnings.push(`已忽略 ${withUser} 个带账号密码的网址`);
  if (invalid) warnings.push(`已忽略 ${invalid} 个无效网址`);
  if (extra) warnings.push("链接超过 20 条，只保留前 20 条");
  return links;
}

function readTotp(login: Record<string, unknown>, warnings: string[]) {
  const totp = login.totp;
  if (totp == null || totp === "") return "";
  if (typeof totp !== "string" || !totp.trim()) { warnings.push("验证器格式无效，已留空"); return ""; }
  try { return normalizeTotpSecret(totp); }
  catch (error) {
    const message = error instanceof Error ? error.message : "验证器无效";
    warnings.push(`${message}，验证器已留空`);
    return "";
  }
}

function readNotes(value: unknown, warnings: string[]) {
  if (value == null) return "";
  if (typeof value !== "string") { warnings.push("备注格式无效，已留空"); return ""; }
  const text = value.trim();
  if (text.length <= NOTES_LIMIT) return text;
  warnings.push("备注已截断为 500 字");
  return text.slice(0, NOTES_LIMIT);
}

function readLoginItem(value: Record<string, unknown>, warnings: string[]): { skip: string } | { site: BitwardenPreparedSite; created: BitwardenCreatedItem } {
  if (value.deletedDate != null) return { skip: "已删除" };
  if (value.type !== 1) return { skip: typeReason(value.type) };
  const rawName = value.name;
  if (typeof rawName !== "string" || !rawName.trim()) return { skip: "没有站点名称" };
  const name = rawName.trim();
  if (name.length > NAME_LIMIT) warnings.push("站点名称已截断为 80 字");
  const login = value.login && typeof value.login === "object" ? value.login as Record<string, unknown> : {};
  const usernameValue = login.username;
  const passwordValue = login.password;
  if (usernameValue != null && typeof usernameValue !== "string") return { skip: "用户名格式无效" };
  if (passwordValue != null && typeof passwordValue !== "string") return { skip: "密码格式无效" };
  const username = typeof usernameValue === "string" ? usernameValue.trim() : "";
  const password = typeof passwordValue === "string" ? passwordValue : "";
  if (username.length > USERNAME_LIMIT) return { skip: "用户名超过 320 字" };
  if (password.length > PASSWORD_LIMIT) return { skip: "密码超过 4096 字" };
  const links = collectLinks(login, warnings);
  if (!links.length) return { skip: "没有可用的 HTTP / HTTPS 网址" };
  const description = readNotes(value.notes, warnings);
  const totpSecret = readTotp(login, warnings);
  const storedName = name.slice(0, NAME_LIMIT);
  return {
    site: { name: storedName, description, links, username, password, totpSecret },
    created: { name: storedName, username, description, links, hasPassword: password.length > 0, totp: totpSecret ? "saved" : "empty", warnings },
  };
}

export function parseBitwardenExport(value: unknown): BitwardenParseResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: "文件不是 Bitwarden 的未加密 JSON 导出" };
  const document = value as { encrypted?: unknown; items?: unknown };
  if (document.encrypted !== false) return { ok: false, error: "请使用未加密的 JSON 导出" };
  if (!Array.isArray(document.items)) return { ok: false, error: "导出文件中没有条目列表" };
  if (document.items.length > BITWARDEN_IMPORT_MAX_ITEMS) return { ok: false, error: `一次最多导入 ${BITWARDEN_IMPORT_MAX_ITEMS} 条` };
  const created: BitwardenCreatedItem[] = [];
  const skipped: BitwardenSkippedItem[] = [];
  const sites: BitwardenPreparedSite[] = [];
  for (const item of document.items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) { skipped.push({ name: "未命名条目", reason: "条目格式无效" }); continue; }
    const warnings: string[] = [];
    const result = readLoginItem(item as Record<string, unknown>, warnings);
    if ("skip" in result) { skipped.push({ name: displayName(item), reason: result.skip }); continue; }
    created.push(result.created);
    sites.push(result.site);
  }
  return { ok: true, preview: { created, skipped, needsAccountKey: sites.some((site) => site.password.length > 0 || site.totpSecret.length > 0) }, sites };
}
