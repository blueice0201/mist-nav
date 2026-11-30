import { z } from "zod";

export const defaultSiteSettings = {
  title: "雾屿 Mist",
  icon: "",
  registration: "",
  registrationOpen: false,
  siteMonitor: true,
};

const webUrl = z.string().trim().max(2048).refine((value) => {
  if (!value) return true;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
}, "请填写完整的 HTTP / HTTPS 网址");

export const siteSettingsInput = z.object({
  title: z.string().trim().min(1, "请填写网站标题").max(60, "网站标题最多 60 个字符"),
  icon: z.string().trim().max(66000, "图标过大，请选择 48 KB 以内的图片").refine((value) => {
    return webUrl.safeParse(value).success || /^data:image\/(png|jpeg|webp|x-icon|vnd.microsoft.icon);base64,[A-Za-z0-9+/]+={0,2}$/.test(value);
  }, "请选择 PNG、JPG、WebP、ICO 图片，或填写 HTTP / HTTPS 图片地址"),
  registration: z.string().trim().max(120, "备案信息最多 120 个字符"),
  registrationOpen: z.boolean().default(false),
  siteMonitor: z.boolean().default(true),
});

export type SiteSettings = z.infer<typeof siteSettingsInput>;
