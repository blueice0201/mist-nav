import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { eq } from "drizzle-orm";
import { expiryStage } from "../src/server/monitor";
import { isPublicAddress, probeSite } from "../src/server/monitor-network";

test("expiry thresholds use exact instants and cover all four stages", () => {
  const now = 1800000000000; const day = 86400000;
  for (const [left, expected] of [[7 * day + 1, null], [7 * day, "7"], [3 * day + 1, "7"], [3 * day, "3"], [day + 1, "3"], [day, "1"], [1, "1"], [0, "expired"], [-1, "expired"]] as const) assert.equal(expiryStage(now + left, now), expected);
});

test("network probes follow redirects, report HTTP errors and block internal addresses by default", async () => {
  for (const address of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.0.1", "100.64.0.1", "::1", "::ffff:127.0.0.1", "fc00::1", "fe80::1", "2001:db8::1"]) assert.equal(isPublicAddress(address), false, address);
  assert.equal(isPublicAddress("8.8.8.8"), true); assert.equal(isPublicAddress("2606:4700:4700::1111"), true);
  assert.equal(isPublicAddress("2001:4860:4860::8888"), true); assert.equal(isPublicAddress("2002:7f00:1::"), false);
  const server = createServer((req, res) => {
    if (req.url === "/redirect") { res.writeHead(302, { Location: "/ok" }); res.end(); }
    else if (req.url === "/loop") { res.writeHead(302, { Location: "/loop" }); res.end(); }
    else { res.writeHead(req.url === "/bad" ? 503 : 200); res.end("ok"); }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const previous = process.env.MONITOR_ALLOW_PRIVATE_NETWORK;
  try {
    delete process.env.MONITOR_ALLOW_PRIVATE_NETWORK;
    await assert.rejects(probeSite(base), /内网/);
    process.env.MONITOR_ALLOW_PRIVATE_NETWORK = "true";
    await probeSite(`${base}/redirect`);
    await assert.rejects(probeSite(`${base}/bad`), /HTTP 503/);
    await assert.rejects(probeSite(`${base}/loop`), /重定向/);
    await assert.rejects(probeSite("file:///etc/passwd"));
  } finally { if (previous === undefined) delete process.env.MONITOR_ALLOW_PRIVATE_NETWORK; else process.env.MONITOR_ALLOW_PRIVATE_NETWORK = previous; await new Promise<void>((resolve) => server.close(() => resolve())); }
});

test("monitor persistence, per-stage deduplication, renewal, retries, owner isolation, locking and backup restore", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mist-monitor-"));
  process.env.DATABASE_PATH = join(directory, "vault.db");
  const { db } = await import("../src/server/db"); const tables = await import("../src/server/schema");
  const { register, sessionFor, lockSession } = await import("../src/server/auth");
  const { saveCertificate, requireCertificate, saveSite, getVault, exportVault } = await import("../src/server/repository");
  const { monitorCertificates, monitorSites } = await import("../src/server/monitor");
  const { getMailSettings, saveMailSettings } = await import("../src/server/mail-settings");
  const token = await register({ username: "admin", password: "monitor-password-123", spaceName: "Monitor", spaceIcon: "mist", spaceDescription: "" }, true);
  const session = sessionFor(token)!; const userId = session.userId;
  const certId = saveCertificate({ name: "Website", url: "https://example.com", notifyEmail: "alerts@example.com" }, userId);
  assert.throws(() => requireCertificate(certId, userId + 1));
  assert.throws(() => saveCertificate({ name: "Other", url: "https://example.org", notifyEmail: "other@example.com" }, userId + 1, certId));
  assert.equal(getVault(userId + 1).certificates.length, 0);
  const siteId = saveSite({ name: "Website", description: "", categoryId: null, credentialId: null, pinned: false, monitor: true, links: ["https://example.com", "https://example.org"] }, session.key, userId);
  assert.equal(getVault(userId).sites[0].status, 0); assert.equal(getVault(userId).sites[0].checkedAt, null);
  const now = 1800000000000; const day = 86400000; let fingerprint = "cert-a"; let failSend = false;
  const sent: string[] = [];
  const deps = {
    mailEnabled: () => true,
    now: () => now,
    certificate: async () => ({ issuer: "Test CA", validFrom: now - day, expiresAt: now + 7 * day, fingerprint, status: 1 as 0 | 1, checkError: "" }),
    send: async (to: string, subject: string) => { if (failSend) throw new Error("SMTP failed"); sent.push(`${to} ${subject}`); },
  };
  // Keep expiry and fingerprint stable within each stage, as they are on a real certificate.
  const expiresAt = now + 7 * day;
  let clock = now;
  deps.now = () => clock;
  deps.certificate = async () => ({ issuer: "Test CA", validFrom: now - day, expiresAt, fingerprint, status: (clock < expiresAt ? 1 : 0) as 0 | 1, checkError: clock < expiresAt ? "" : "证书已过期" });
  for (const left of [7, 3, 1, 0]) {
    clock = expiresAt - left * day;
    assert.equal((await monitorCertificates(deps)).notified, 1);
    assert.equal((await monitorCertificates(deps)).notified, 0);
  }
  assert.equal(sent.length, 4); assert.match(sent[3], /已过期/);
  const { setCertificateAccess } = await import("../src/server/admin");
  setCertificateAccess(userId, userId, "disabled");
  assert.equal((await monitorCertificates({ ...deps, certificate: async () => { throw new Error("Must not probe unauthorized certificates"); } })).checked, 0);
  assert.equal(getVault(userId).certificates.length, 0);
  assert.equal(exportVault(userId).certificates.length, 1);
  assert.throws(() => requireCertificate(certId, userId), /未授权/);
  setCertificateAccess(userId, userId, "enabled");
  // Revocation while a TLS probe is in flight must prevent result writes and mail.
  const previousCheckedAt = requireCertificate(certId, userId).checkedAt;
  const revoked = await monitorCertificates({ ...deps, certificate: async () => {
    setCertificateAccess(userId, userId, "disabled"); return deps.certificate();
  } });
  assert.equal(revoked.checked, 0); assert.equal(revoked.notified, 0);
  setCertificateAccess(userId, userId, "enabled");
  assert.equal(requireCertificate(certId, userId).checkedAt, previousCheckedAt);
  fingerprint = "cert-b"; clock = now;
  assert.equal((await monitorCertificates({ ...deps, mailEnabled: () => false })).notified, 0);
  assert.equal((await monitorCertificates({ ...deps, mailEnabled: () => false })).notificationErrors, 0);
  failSend = true; assert.equal((await monitorCertificates(deps)).notificationErrors, 1);
  failSend = false; assert.equal((await monitorCertificates(deps)).notified, 1);
  assert.equal((await monitorCertificates(deps)).notified, 0);
  const restartCheck = spawnSync(process.execPath, ["-e", `process.env.DATABASE_PATH = ${JSON.stringify(process.env.DATABASE_PATH)}; require('./.test-build/src/server/monitor').monitorCertificates({ mailEnabled: () => true, now: () => ${now}, certificate: async () => ({ issuer: 'Test CA', validFrom: ${now - day}, expiresAt: ${expiresAt}, fingerprint: 'cert-b', status: 1, checkError: '' }), send: async () => { throw new Error('Duplicate notification'); } }).then((result) => { console.log(JSON.stringify(result)); require('./.test-build/src/server/db').db().$client.close(); }).catch(() => process.exit(1));`], { cwd: resolve(__dirname, "../.."), encoding: "utf8" });
  assert.equal(restartCheck.status, 0, restartCheck.stderr); assert.equal(JSON.parse(restartCheck.stdout).notified, 0); assert.equal(JSON.parse(restartCheck.stdout).notificationErrors, 0);
  const originalUpdatedAt = requireCertificate(certId, userId).updatedAt;
  assert.equal(originalUpdatedAt, getVault(userId).certificates[0].updatedAt);
  const tlsFailure = await monitorCertificates({ ...deps, certificate: async () => { throw new Error("TLS unavailable"); } });
  assert.equal(tlsFailure.abnormal, 1); assert.equal(tlsFailure.notified, 0);
  assert.match(requireCertificate(certId, userId).checkError, /TLS unavailable/);
  assert.equal((await monitorSites({ now: () => now, site: async (url) => { if (url.endsWith(".org")) throw new Error("HTTP 500"); } })).abnormal, 1);
  assert.equal(getVault(userId).sites[0].status, 0); assert.match(getVault(userId).sites[0].checkError, /example\.org/);
  assert.equal((await monitorSites({ now: () => now + 3 * day, site: async () => {} })).abnormal, 0);
  assert.equal(getVault(userId).sites[0].status, 1);
  // Editing unrelated metadata must not overwrite monitoring results.
  const site = getVault(userId).sites[0]; saveSite({ ...site, name: "Renamed" }, session.key, userId, siteId);
  assert.equal(getVault(userId).sites[0].status, 1);
  db().$client.prepare("INSERT INTO monitor_locks VALUES ('sites', 'another-process', ?)").run(Date.now() + 120000);
  await assert.rejects(monitorSites(), /正在运行/);
  db().$client.prepare("DELETE FROM monitor_locks").run();
  // SMTP passwords never appear in public settings, raw database JSON or personal backups.
  saveMailSettings({ enabled: true, host: "smtp.example.com", port: 465, security: "tls", username: "sender", from: "sender@example.com", password: "smtp-test-password" });
  assert.equal(getMailSettings().hasPassword, true); assert.ok(!JSON.stringify(getMailSettings()).includes("smtp-test-password"));
  const raw = db().select().from(tables.settings).where(eq(tables.settings.key, "mail_settings")).get()!.value;
  assert.ok(!raw.includes("smtp-test-password")); assert.equal(readFileSync(join(directory, "keys", ".mail-key")).length, 32);
  saveMailSettings({ ...getMailSettings(), password: "" }); assert.equal(getMailSettings().hasPassword, true);
  const backup = exportVault(userId); assert.equal(backup.certificates.length, 1); assert.ok(!JSON.stringify(backup).includes("mail_settings"));
  const backupFile = join(directory, "backup.json"); const restoredFile = join(directory, "restored.db"); writeFileSync(backupFile, JSON.stringify(backup));
  const restore = spawnSync(process.execPath, ["scripts/restore.mjs", backupFile, restoredFile], { cwd: resolve(__dirname, "../.."), encoding: "utf8" });
  assert.equal(restore.status, 0, restore.stderr);
  // A new process proves notification records survive restarts and migrations preserve backup fields.
  const inspect = spawnSync(process.execPath, ["-e", `process.env.DATABASE_PATH = ${JSON.stringify(restoredFile)}; const { db } = require('./.test-build/src/server/db'); const d = db(); console.log(JSON.stringify({ certificates: d.$client.prepare('SELECT * FROM certificates').all(), sites: d.$client.prepare('SELECT status FROM sites').all(), violations: d.$client.prepare('PRAGMA foreign_key_check').all() })); d.$client.close();`], { cwd: resolve(__dirname, "../.."), encoding: "utf8" });
  assert.equal(inspect.status, 0, inspect.stderr); const restored = JSON.parse(inspect.stdout);
  assert.equal(restored.certificates.length, 1); assert.equal(restored.certificates[0].url, "https://example.com"); assert.equal(restored.sites[0].status, 1); assert.deepEqual(restored.violations, []);
  saveCertificate({ ...requireCertificate(certId, userId), url: "https://new.example.com" }, userId, certId);
  assert.equal(requireCertificate(certId, userId).checkedAt, null); assert.equal(requireCertificate(certId, userId).expiresAt, null);
  db().delete(tables.certificates).where(eq(tables.certificates.id, certId)).run();
  assert.equal(db().select().from(tables.certificateNotifications).all().length, 0);
  lockSession(token);
});
