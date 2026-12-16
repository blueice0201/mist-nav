import { z } from "zod";

export const defaultMailSettings = { enabled: false, host: "", port: 465, security: "tls" as "tls" | "starttls", username: "", from: "", hasPassword: false };
export const mailSettingsInput = z.object({
  enabled: z.boolean(),
  host: z.string().trim().max(253).refine((value) => !/[\s/\\@:#?]/.test(value), "SMTP 服务器请填写主机名"),
  port: z.number().int().min(1).max(65535),
  security: z.enum(["tls", "starttls"]),
  username: z.string().trim().max(320),
  from: z.string().trim().max(320).refine((value) => !value || z.email().safeParse(value).success, "请填写有效的发件邮箱"),
  password: z.string().max(4096).optional(), clearPassword: z.boolean().optional(),
}).superRefine((value, ctx) => {
  if (value.enabled && (!value.host || !value.from)) ctx.addIssue({ code: "custom", message: "启用邮件功能需要填写 SMTP 服务器和发件邮箱" });
});
export type MailSettingsInput = z.infer<typeof mailSettingsInput>;
export type MailSettings = Omit<MailSettingsInput, "password" | "clearPassword"> & { hasPassword: boolean };
