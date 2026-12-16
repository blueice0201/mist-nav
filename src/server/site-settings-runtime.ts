import { defaultSiteSettings, siteSettingsInput, type SiteSettings } from "../lib/site-settings";
import { getRuntimeDatabase } from "./runtime-database";

const SETTINGS_KEY = "site_settings";

export async function getSiteSettingsRuntime(): Promise<SiteSettings> {
  const database = await getRuntimeDatabase();
  const row = await database.first<{ value: string }>("SELECT value FROM settings WHERE key = ?", [SETTINGS_KEY]);
  if (!row) return { ...defaultSiteSettings };
  try {
    const parsed = siteSettingsInput.safeParse(JSON.parse(row.value));
    return parsed.success ? parsed.data : { ...defaultSiteSettings };
  } catch {
    return { ...defaultSiteSettings };
  }
}

export async function saveSiteSettingsRuntime(input: SiteSettings) {
  const database = await getRuntimeDatabase();
  const value = JSON.stringify(siteSettingsInput.parse(input));
  await database.execute(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [SETTINGS_KEY, value],
  );
  return getSiteSettingsRuntime();
}




