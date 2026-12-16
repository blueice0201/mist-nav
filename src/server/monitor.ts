import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "./db";
import { getDatabase } from "./db/provider";
import { pruneExpiredNoteLinks, runSiteChecks } from "./monitor-batch";
import { certificates, certificateNotifications } from "./schema";
import { probeCertificate, probeSite, type CertificateProbe } from "./monitor-network";
import { getMailSettings, sendNotification } from "./mail-settings";
import { AppError, hasCertificateAccess } from "./auth";
import { requireCertificate } from "./repository";

const DAY = 86400000;
export function expiryStage(expiresAt: number, now = Date.now()): "expired" | "1" | "3" | "7" | null {
  const left = expiresAt - now;
  return left <= 0 ? "expired" : left <= DAY ? "1" : left <= 3 * DAY ? "3" : left <= 7 * DAY ? "7" : null;
}
function message(error: unknown) { return (error instanceof Error ? error.message : "检测失败").slice(0, 500); }
type Dependencies = { site: typeof probeSite; certificate: typeof probeCertificate; send: typeof sendNotification; now: () => number; mailEnabled: () => boolean };
const defaults: Dependencies = { site: probeSite, certificate: probeCertificate, send: sendNotification, now: Date.now, mailEnabled: () => getMailSettings().enabled };

async function locked<T>(name: string, task: (assertLease: () => void) => Promise<T>) {
  const sqlite = db().$client; const token = randomUUID();
  const lease = () => Date.now() + 120000;
  const claimed = sqlite.prepare(`INSERT INTO monitor_locks(name, token, expires_at) VALUES (?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET token = excluded.token, expires_at = excluded.expires_at WHERE monitor_locks.expires_at < ?`)
    .run(name, token, lease(), Date.now()).changes;
  if (!claimed) throw new AppError("检测任务正在运行，请稍后重试", 409);
  let leaseError: unknown;
  const assertLease = () => {
    if (leaseError) throw leaseError;
    if (!sqlite.prepare("UPDATE monitor_locks SET expires_at = ? WHERE name = ? AND token = ?").run(lease(), name, token).changes) throw new Error("检测任务锁已失效");
  };
  const heartbeat = setInterval(() => { try { assertLease(); } catch (error) { leaseError = error; } }, 30000); heartbeat.unref();
  try { return await task(assertLease); }
  finally { clearInterval(heartbeat); sqlite.prepare("DELETE FROM monitor_locks WHERE name = ? AND token = ?").run(name, token); }
}
const nodeLock = { busy: "throw" as const, heartbeatMs: 30000, leaseMs: 120000 };
export async function monitorSites(overrides: Partial<Dependencies> = {}) {
  const deps = { ...defaults, ...overrides };
  const result = await runSiteChecks(await getDatabase(), { ...nodeLock, probe: deps.site, now: deps.now });
  return {
    checked: result.checked,
    abnormal: result.abnormal,
    ...(result.skipped ? { skipped: true } : {}),
  };
}
export async function monitorCertificates(overrides: Partial<Dependencies> = {}, target?: { id: number; userId: number }) {
  const deps = { ...defaults, ...overrides };
  return locked("certificates", async (assertLease) => {
    const summary = { checked: 0, abnormal: 0, notified: 0, notificationErrors: 0 };
    for (const row of db().select().from(certificates).where(target ? and(eq(certificates.id, target.id), eq(certificates.userId, target.userId)) : undefined).all()) {
      if (!hasCertificateAccess(row.userId)) continue;
      assertLease(); let result: CertificateProbe;
      try { result = await deps.certificate(row.url); }
      catch (error) {
        if (!hasCertificateAccess(row.userId)) continue;
        const changed = db().update(certificates).set({ status: 0, checkedAt: deps.now(), checkError: message(error) })
          .where(and(eq(certificates.id, row.id), eq(certificates.url, row.url))).run();
        if (changed.changes) { summary.checked++; summary.abnormal++; }
        // Never notify from stale dates when the current TLS handshake failed.
        continue;
      }
      if (!hasCertificateAccess(row.userId)) continue;
      const updated = db().update(certificates).set({ ...result, checkedAt: deps.now() })
        .where(and(eq(certificates.id, row.id), eq(certificates.url, row.url), eq(certificates.notifyEmail, row.notifyEmail))).run();
      if (!updated.changes) continue;
      summary.checked++; if (!result.status) summary.abnormal++;
      const stage = expiryStage(result.expiresAt, deps.now()); if (!stage || !row.notifyEmail.trim() || !deps.mailEnabled()) continue;
      const key = createHash("sha256").update(JSON.stringify([row.id, row.url, result.fingerprint, result.expiresAt, row.notifyEmail, stage])).digest("hex");
      if (db().select().from(certificateNotifications).where(eq(certificateNotifications.key, key)).get()) continue;
      const label = stage === "expired" ? "已过期" : `${stage} 天内到期`;
      assertLease();
      try {
        await deps.send(row.notifyEmail, `证书${label}：${row.name}`, [
          `证书：${row.name}`, `监测地址：${row.url}`, `状态：${label}`,
          `到期时间：${new Date(result.expiresAt).toISOString()}（UTC）`, `签发机构：${result.issuer}`,
          `检测结果：${result.checkError || "证书有效"}`, "请及时续期并部署新证书。",
        ].join("\n"));
        // Deletion during sending must not fail the entire batch.
        if (db().select().from(certificates).where(eq(certificates.id, row.id)).get()) db().insert(certificateNotifications).values({ key, certificateId: row.id, sentAt: deps.now() }).onConflictDoNothing().run();
        summary.notified++;
      } catch { summary.notificationErrors++; console.error(`证书 #${row.id} 邮件发送失败，将在下次检测时重试。`); }
    }
    return summary;
  });
}

export async function pruneNoteLinks(now = Date.now()) {
  const result = await pruneExpiredNoteLinks(await getDatabase(), now, nodeLock);
  return { deleted: result.deleted };
}

export async function monitorCertificate(id: number, userId: number, overrides: Partial<Dependencies> = {}) {
  requireCertificate(id, userId);
  const summary = await monitorCertificates({ ...overrides, mailEnabled: () => false }, { id, userId });
  const certificate = requireCertificate(id, userId);
  if (!summary.checked) throw new AppError("证书信息已变更，请重新检测", 409);
  return certificate;
}
