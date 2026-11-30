import { z } from "zod";
import { siteSettingsInput } from "./site-settings";

export const spaceIcons = ["mist", "orbit", "leaf", "star"] as const;
export const usernameInput = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9_-]{2,31}$/, "账号需为 3–32 位字母、数字、下划线或短横线");
const emailInput = z.string().trim().max(320).refine((value) => !value || z.email().safeParse(value).success, "请填写有效的邮箱");
export const accountInfoInput = z.object({ username: usernameInput, email: emailInput, emailCode: z.string().trim().max(32).optional() }).strict();
export const accountEmailCodeInput = z.object({ email: emailInput }).strict();
export const registrationEmailCodeInput = z.object({ email: emailInput.refine(Boolean, "请填写注册邮箱") }).strict();
export const profileInput = z.object({
  email: emailInput.optional(),
  spaceName: z.string().trim().min(1, "请填写空间名称").max(40, "空间名称最多 40 个字符"),
  spaceIcon: z.union([z.enum(spaceIcons), siteSettingsInput.shape.icon.refine(Boolean, "请选择空间图标")]),
  spaceDescription: z.string().trim().max(160, "空间简述最多 160 个字符").default(""),
});
/** 空间账号密码：至少 6 位，且同时包含字母与数字。 */
export const spacePassword = z
  .string()
  .min(6, "密码至少需要 6 个字符")
  .max(256)
  .refine((value) => /[A-Za-z]/.test(value) && /\d/.test(value), "密码需要同时包含字母和数字");

export const registerInput = profileInput.extend({
  username: usernameInput,
  password: spacePassword,
  emailCode: z.string().trim().max(32).optional(),
  emailChallenge: z.uuid().optional(),
});

export const factorCode = z.string().trim().max(32).regex(/^(?:\d{6}|[a-fA-F0-9]{4}(?:-[a-fA-F0-9]{4}){4}|[a-fA-F0-9]{20})$/, "请输入 6 位验证码或完整的恢复码");
export const loginInput = z.object({ username: usernameInput, password: z.string().min(1, "请填写密码").max(256), code: factorCode.optional() });
export const preferencesInput = z.object({ siteQuickJump: z.boolean() }).strict();
export const reauthInput = z.object({ password: z.string().min(1, "请填写当前账号密码").max(256) });
export const changePasswordInput = z.object({
  currentPassword: z.string().min(1, "请填写当前账号密码").max(256),
  password: spacePassword,
}).strict();
export const confirmTwoFactorInput = z.object({ code: z.string().regex(/^\d{6}$/, "请输入 6 位验证码") });
export const manageTwoFactorInput = reauthInput.extend({ code: factorCode });
export type RegisterInput = z.infer<typeof registerInput>;
export type ProfileInput = z.infer<typeof profileInput>;
export type AccountInfoInput = z.infer<typeof accountInfoInput>;
export type PreferencesInput = z.infer<typeof preferencesInput>;
