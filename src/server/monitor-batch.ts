import { AppError } from "./app-error";
import { defaultSiteSettings, siteSettingsInput } from "../lib/site-settings";
import type { DatabaseAdapter } from "./db/types";

type LockOptions = { leaseMs?: number; heartbeatMs?: number; busy?: "throw" | "skip" };
type SiteProbe = (url: string) => Promise<void>;

const claimLock = `INSERT INTO monitor_locks(name, token, expires_at) VALUES (?, ?, ?)
  ON CONFLICT(name) DO UPDATE SET token = excluded.token, expires_at = excluded.expires_at WHERE monitor_locks.expires_at < ?`;

function errorMessage(error: unknown) {
  return (error instanceof Error ? error.message : "检测失败").slice(0, 500);
}

function linkList(value: unknown) {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

function linksParam(value: unknown) {
  return typeof value === "string" ? value : JSON.stringify(value ?? []);
}

async function withMonitorLock<T>(database: DatabaseAdapter, name: string, task: (assertLease: () => Promise<void>) => Promise<T>, options?: LockOptions) {
  const leaseMs = options?.leaseMs ?? 120000;
  const token = globalThis.crypto.randomUUID();
  const lease = () => Date.now() + leaseMs;
  const claimed = await database.execute(claimLock, [name, token, lease(), Date.now()]);
  if (!claimed.changes) {
    if (options?.busy === "skip") return { skipped: true as const };
    throw new AppError("检测任务正在运行，请稍后重试", 409);
  }
  let leaseError: unknown;
  const assertLease = async () => {
    if (leaseError) throw leaseError;
    const renewed = await database.execute("UPDATE monitor_locks SET expires_at = ? WHERE name = ? AND token = ?", [lease(), name, token]);
    if (!renewed.changes) throw new Error("检测任务锁已失效");
  };
  const heartbeat = options?.heartbeatMs
    ? setInterval(() => { void assertLease().catch((error) => { leaseError = error; }); }, options.heartbeatMs)
    : undefined;
  if (heartbeat && typeof heartbeat === "object" && "unref" in heartbeat) heartbeat.unref();
  try {
    return { skipped: false as const, value: await task(assertLease) };
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    await database.execute("DELETE FROM monitor_locks WHERE name = ? AND token = ?", [name, token]);
  }
}

const SITE_CHECK_INTERVAL_MS = 3 * 86400000;

async function siteMonitorEnabled(database: DatabaseAdapter) {
  const row = await database.first<{ value: string }>("SELECT value FROM settings WHERE key = ?", ["site_settings"]);
  if (!row) return defaultSiteSettings.siteMonitor;
  try {
    const parsed = siteSettingsInput.safeParse(JSON.parse(row.value));
    return parsed.success ? parsed.data.siteMonitor : defaultSiteSettings.siteMonitor;
  } catch { return defaultSiteSettings.siteMonitor; }
}

export async function runSiteChecks(database: DatabaseAdapter, options: LockOptions & { probe: SiteProbe; now?: () => number }): Promise<{ checked: number; abnormal: number; skipped?: boolean }> {
  // Global kill switch from the admin settings page: skip all site checks when disabled.
  if (!await siteMonitorEnabled(database)) return { checked: 0, abnormal: 0, skipped: true };
  const now = options.now ?? Date.now;
  const outcome = await withMonitorLock(database, "sites", async (assertLease) => {
    const summary = { checked: 0, abnormal: 0 };
    const dueBefore = now() - SITE_CHECK_INTERVAL_MS;
    const rows = await database.query<{ id: number; links: unknown; updated_at: number }>(
      "SELECT id, links, updated_at FROM sites WHERE archived_at IS NULL AND monitor = 1 AND (checked_at IS NULL OR checked_at <= ?) ORDER BY id",
      [dueBefore],
    );
    for (const row of rows) {
      await assertLease();
      const links = linkList(row.links);
      const storedLinks = linksParam(row.links);
      const updatedAt = Number(row.updated_at);
      const errors: string[] = [];
      const stillActive = () => database.first("SELECT id FROM sites WHERE id = ? AND archived_at IS NULL AND monitor = 1 AND links = ? AND updated_at = ?", [row.id, storedLinks, updatedAt]);
      for (const url of links) {
        if (!await stillActive()) break;
        try { await options.probe(url); } catch (error) { errors.push(`${url}：${errorMessage(error)}`); }
      }
      if (!links.length) errors.push("站点没有网址入口");
      const status = errors.length ? 0 : 1;
      const updated = await database.execute(
        "UPDATE sites SET status = ?, checked_at = ?, check_error = ? WHERE id = ? AND archived_at IS NULL AND monitor = 1 AND links = ? AND updated_at = ?",
        [status, now(), errors.join("；").slice(0, 2000), row.id, storedLinks, updatedAt],
      );
      if (updated.changes) {
        summary.checked++;
        if (!status) summary.abnormal++;
      }
    }
    return summary;
  }, options);
  if (outcome.skipped) return { checked: 0, abnormal: 0, skipped: true };
  return outcome.value;
}

export async function pruneExpiredNoteLinks(database: DatabaseAdapter, now = Date.now(), options?: LockOptions): Promise<{ deleted: number; skipped?: boolean }> {
  const outcome = await withMonitorLock(database, "note-links", async (assertLease) => {
    await assertLease();
    const result = await database.execute("DELETE FROM note_links WHERE expires_at IS NOT NULL AND expires_at <= ?", [now]);
    return { deleted: result.changes };
  }, options);
  if (outcome.skipped) return { deleted: 0, skipped: true };
  return outcome.value;
}
