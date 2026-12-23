import type { Metadata } from "next";
import { defaultSiteSettings } from "@/lib/site-settings";
import { appearanceScript } from "@/lib/appearance";
import "./globals.css";

export const metadata: Metadata = {
  title: defaultSiteSettings.title,
  description: "保存常去的网址，妥善保存账号与验证器。一个安静、有序的私人网络空间。",
  icons: { icon: "/mist.svg", apple: "/mist.svg" },
  robots: { index: false, follow: false },
};
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-CN" suppressHydrationWarning><head><script id="mist-appearance" dangerouslySetInnerHTML={{ __html: appearanceScript }} /></head><body>{children}</body></html>;
}
