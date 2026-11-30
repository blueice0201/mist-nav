import { z } from "zod";
import { spacePassword } from "./account";
import { categoryIcons } from "./category-icons";
import { SITE_ACCESS_PASSWORD_MAX_LENGTH } from "./sites";
import { siteTagsInput } from "./site-tags";

export const httpUrl = z.string().trim().max(2048).url({ error: "请输入完整网址，例如 https://example.com", abort: true }).refine((value) => {
  const url = new URL(value);
  return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password;
}, "仅支持不含账号密码的 HTTP / HTTPS 网址");

export function normalizeTotpSecret(value: string) {
  let secret = value.trim();
  if (/^otpauth:\/\//i.test(secret)) {
    const uri = new URL(secret);
    if (uri.protocol !== "otpauth:" || uri.hostname !== "totp") throw new Error("仅支持 TOTP 验证器");
    if (uri.searchParams.has("algorithm") && uri.searchParams.get("algorithm")?.toUpperCase() !== "SHA1") throw new Error("当前支持 SHA1 验证器");
    if (uri.searchParams.has("digits") && uri.searchParams.get("digits") !== "6") throw new Error("当前支持 6 位验证码");
    if (uri.searchParams.has("period") && uri.searchParams.get("period") !== "30") throw new Error("当前支持 30 秒验证码");
    secret = uri.searchParams.get("secret") || "";
  }
  secret = secret.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase();
  if (!/^[A-Z2-7]{16,128}$/.test(secret)) throw new Error("请输入有效的 Base32 密钥或 otpauth:// 链接");
  return secret;
}

const totpSecret = z.string().max(2048).transform((value, ctx) => {
  if (!value.trim()) return "";
  try { return normalizeTotpSecret(value); }
  catch (error) { ctx.addIssue({ code: "custom", message: error instanceof Error ? error.message : "验证器密钥无效" }); return z.NEVER; }
});

export const credentialInput = z.object({
  title: z.string().trim().min(1, "请填写凭据名称").max(80),
  username: z.string().trim().max(320),
  password: z.string().max(4096).optional(),
  totpSecret: z.never({ error: "请在站点中设置验证器密钥" }).optional(),
});
export const weighInput = z.number().int("排序值必须为整数").min(-2147483648).max(2147483647);
export const siteAccessPasswordInput = z.union([
  z.string().min(1, "请设置访问密码").max(SITE_ACCESS_PASSWORD_MAX_LENGTH, `访问密码最多 ${SITE_ACCESS_PASSWORD_MAX_LENGTH} 个字符`),
  z.null(),
]).optional();
export const categoryInput = z.object({
  name: z.string().trim().min(1, "请填写分类名称").max(30),
  icon: z.enum(categoryIcons.map(({ id }) => id), { error: "请选择预设分类图标" }).optional(),
  parentId: z.number().int().positive().nullable().optional(),
  weigh: z.preprocess((value) => value === null || (typeof value === "string" && !value.trim()) ? undefined : value, weighInput.optional()),
});
export const categoryOrderInput = z.object({ categories: z.array(z.object({
  id: z.number().int().positive(), parentId: z.number().int().positive().nullable(), weigh: weighInput,
})).max(2000) });
export const siteInput = z.object({
  name: z.string().trim().min(1, "请填写站点名称").max(80),
  description: z.string().trim().max(500).default(""),
  categoryId: z.number().int().positive().nullable(),
  credentialId: z.number().int().positive().nullable(),
  links: z.array(httpUrl).min(1, "至少添加一个网址").max(20),
  tags: siteTagsInput.optional(),
  pinned: z.boolean().default(false),
  monitor: z.boolean().default(false),
  isPublic: z.boolean().optional(),
  newCredential: credentialInput.optional(),
  credential: credentialInput.pick({ username: true, password: true }).optional(),
  totpSecret: totpSecret.optional(),
  accessPassword: siteAccessPasswordInput,
  weigh: z.preprocess((value) => value === null || (typeof value === "string" && !value.trim()) ? undefined : value, weighInput.optional()),
}).refine((value) => !value.newCredential || !value.credential, { message: "请勿同时提交两份凭据", path: ["credential"] });
export const passwordInput = z.object({ password: spacePassword });

export const certificateInput = z.object({
  name: z.string().trim().min(1, "请填写证书名称").max(80),
  url: z.string().trim().min(1, "请填写证书监测地址").max(2048)
    .transform((value) => {
      if (/^https?:\/\//i.test(value)) return value.replace(/^https?:\/\//i, "https://");
      if (/^[a-z][a-z\d+.-]*:\/\//i.test(value)) return value;
      return `https://${value.replace(/^\/\//, "")}`;
    })
    .pipe(z.string().max(2048).url("请输入有效的 HTTPS 地址，例如 https://example.com"))
    .pipe(z.string().refine((value) => {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password;
    }, "仅支持不含账号密码的 HTTPS 网址")),
  notifyEmail: z.string().trim().max(320).refine((value) => !value || z.email().safeParse(value).success, "请填写有效的通知邮箱").default(""),
});
