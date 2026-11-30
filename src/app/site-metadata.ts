import type { Metadata } from "next";
import { getSiteSettingsRuntime } from "@/server/site-settings-runtime";

export async function generateSiteMetadata(): Promise<Metadata> {
  const settings = await getSiteSettingsRuntime();
  return { title: settings.title, icons: { icon: settings.icon || "/mist.svg", apple: settings.icon || "/mist.svg" } };
}
