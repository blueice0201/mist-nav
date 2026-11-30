import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import Database from "better-sqlite3";
import { certificateStatus, CERTIFICATE_EXPIRY_WARNING_MS } from "../src/lib/certificates";
import { deriveKeys } from "../src/server/crypto";

test("certificate status warns only within seven days; expired or invalid certificates remain abnormal", () => {
  const now = 1800000000000;
  for (const [left, status] of [[CERTIFICATE_EXPIRY_WARNING_MS + 1, 1], [CERTIFICATE_EXPIRY_WARNING_MS, 2], [86400000, 2], [1, 2], [0, 0], [-1, 0]] as const) {
    assert.equal(certificateStatus(now + left, "", now), status);
  }
  for (const error of ["证书尚未生效", "证书链验证失败", "域名不匹配"]) {
    assert.equal(certificateStatus(now + 86400000, error, now), 0);
    assert.equal(certificateStatus(now + CERTIFICATE_EXPIRY_WARNING_MS + 1, error, now), 0);
  }
});

test("certificate status two persists through checks and backups without losing rows or notifications", async () => {
  const root = resolve(__dirname, "../..");
  const directory = mkdtempSync(join(tmpdir(), "mist-certificate-status-"));
  const filename = join(directory, "vault.db"); process.env.DATABASE_PATH = filename;
  const now = 1800000000000;
  const salt = randomBytes(32).toString("hex");
  const { verifier, key } = await deriveKeys("certificate-status-123", salt); key.fill(0);
  const { db } = await import("../src/server/db");
  const fixture = db().$client;
  fixture.prepare("INSERT INTO users (id, username, salt, verifier, role, space_name, space_icon, space_description, created_at, auth_ref, certificate_access) VALUES (1, 'admin', ?, ?, 'admin', 'Test', 'mist', '', ?, 'test-ref', 'enabled')").run(salt, verifier, now);
  const insert = fixture.prepare("INSERT INTO certificates (id, user_id, name, url, notify_email, status, created_at, updated_at) VALUES (?, 1, ?, 'https://example.com', '', ?, ?, ?)");
  insert.run(1, "Pending", 0, now, now); insert.run(2, "Normal", 1, now, now);
  insert.run(3, "Expiring", 1, now, now); insert.run(99, "Deleted", 0, now, now);
  fixture.exec("DELETE FROM certificates WHERE id = 99; INSERT INTO certificate_notifications VALUES ('existing-reminder', 3, 123);");
  const { requireCertificate, exportVault, saveCertificate } = await import("../src/server/repository");
  const { monitorCertificate, monitorCertificates } = await import("../src/server/monitor");
  try {
    const sqlite = db().$client;
    assert.deepEqual(sqlite.prepare("SELECT id, status FROM certificates ORDER BY id").all(), [{ id: 1, status: 0 }, { id: 2, status: 1 }, { id: 3, status: 1 }]);
    assert.equal((sqlite.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'certificates'").get() as { seq: number }).seq, 99);
    assert.equal((sqlite.prepare("SELECT count(*) AS total FROM certificate_notifications").get() as { total: number }).total, 1);
    assert.throws(() => sqlite.prepare("UPDATE certificates SET status = 3 WHERE id = 3").run(), /CHECK/);
    assert.throws(() => sqlite.prepare("UPDATE certificates SET status = NULL WHERE id = 3").run(), /NOT NULL/);
    let expiresAt = now + CERTIFICATE_EXPIRY_WARNING_MS;
    const deps = { now: () => now, certificate: async () => ({ issuer: "Test CA", validFrom: now - 86400000, expiresAt, fingerprint: "test-cert", checkError: "", status: certificateStatus(expiresAt, "", now) }), mailEnabled: () => false };
    assert.equal((await monitorCertificate(3, 1, deps)).status, 2);
    assert.equal(requireCertificate(1, 1).checkedAt, null);
    const summary = await monitorCertificates(deps, { id: 3, userId: 1 });
    assert.equal(summary.checked, 1); assert.equal(summary.abnormal, 0);
    expiresAt = now + CERTIFICATE_EXPIRY_WARNING_MS + 1;
    assert.equal((await monitorCertificate(3, 1, deps)).status, 1);
    expiresAt = now;
    assert.equal((await monitorCertificate(3, 1, deps)).status, 0);
    expiresAt = now + 86400000;
    assert.equal((await monitorCertificate(3, 1, deps)).status, 2);
    const backupPath = join(directory, "backup.json"); const restoredPath = join(directory, "restored.db");
    writeFileSync(backupPath, JSON.stringify(exportVault(1)));
    const restore = spawnSync(process.execPath, ["scripts/restore.mjs", backupPath, restoredPath], { cwd: root, encoding: "utf8" });
    assert.equal(restore.status, 0, restore.stderr);
    const restored = new Database(restoredPath);
    assert.equal((restored.prepare("SELECT status FROM certificates WHERE id = 3").get() as { status: number }).status, 2);
    restored.close();
    const cached = globalThis as typeof globalThis & { mistDbVersion?: number }; cached.mistDbVersion = 22;
    assert.equal(requireCertificate(3, 1).status, 2);
    assert.deepEqual(db().$client.prepare("PRAGMA foreign_key_check").all(), []);
    assert.ok(saveCertificate({ name: "New", url: "https://new.example.com", notifyEmail: "" }, 1) > 99);
    db().$client.prepare("DELETE FROM certificates WHERE id = 3").run();
    assert.equal((db().$client.prepare("SELECT count(*) AS total FROM certificate_notifications").get() as { total: number }).total, 0);
  } finally { db().$client.close(); }
});
