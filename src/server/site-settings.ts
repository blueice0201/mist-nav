import { eq } from "drizzle-orm";
import { defaultSiteSettings, siteSettingsInput, type SiteSettings } from "../lib/site-settings";
import { db, database } from "./db";
import type { DatabaseAdapter } from "./db/types";
import { settings } from "./schema";

const SETTINGS_KEY = "site_settings";

export function getSiteSettings(): SiteSettings {
  const value = db().select().from(settings).where(eq(settings.key, SETTINGS_KEY)).get()?.value;
  if (!value) return { ...defaultSiteSettings };
  try {
    const parsed = siteSettingsInput.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : { ...defaultSiteSettings };
  } catch { return { ...defaultSiteSettings }; }
}

export function saveSiteSettings(input: SiteSettings) {
  const value = JSON.stringify(siteSettingsInput.parse(input));
  db().insert(settings).values({ key: SETTINGS_KEY, value }).onConflictDoUpdate({ target: settings.key, set: { value } }).run();
  return getSiteSettings();
}


export async function getSiteSettingsAsync(adapter?: DatabaseAdapter): Promise<SiteSettings> {
  const connection = adapter ?? await database();
  const row = await connection.first<{ value: string }>("SELECT value FROM settings WHERE key = ?", [SETTINGS_KEY]);
  if (!row) return { ...defaultSiteSettings };
  try {
    const parsed = siteSettingsInput.safeParse(JSON.parse(row.value));
    return parsed.success ? parsed.data : { ...defaultSiteSettings };
  } catch {
    return { ...defaultSiteSettings };
  }
}

export async function saveSiteSettingsAsync(input: SiteSettings, adapter?: DatabaseAdapter) {
  const connection = adapter ?? await database();
  const value = JSON.stringify(siteSettingsInput.parse(input));
  await connection.execute(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [SETTINGS_KEY, value],
  );
  return getSiteSettingsAsync(connection);
}
