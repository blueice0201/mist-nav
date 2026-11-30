import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdminUser } from "../src/lib/admin";

test("the current schema constrains user settings; admin lists paginate and authorization survives reconnect", async () => {
  process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "mist-admin-")), "vault.db");
  const { db } = await import("../src/server/db");
  const { getUser, updatePreferences } = await import("../src/server/auth");
  const { listAdmin, setCertificateAccess, setStorageQuota } = await import("../src/server/admin");
  db().$client.exec(`INSERT INTO users (username, salt, verifier, role, space_name, space_icon, space_description, created_at, auth_ref, certificate_access)
    VALUES ('old-admin', 'secret-salt', 'secret-verifier', 'admin', 'Admin', 'mist', '', 1, 'admin-ref', 'enabled'),
      ('old-user', 'secret-salt', 'secret-verifier', 'user', 'User', 'mist', '', 1, 'user-ref', 'disabled');`);
  assert.equal(getUser(1)!.certificateAccess, "enabled"); assert.equal(getUser(2)!.certificateAccess, "disabled");
  assert.equal(getUser(1)!.siteQuickJump, false); assert.equal(getUser(2)!.siteQuickJump, false);
  assert.equal(getUser(1)!.storageQuotaMb, 200); assert.equal(getUser(2)!.storageQuotaMb, 200);
  const updateQuota = db().$client.prepare("UPDATE users SET storage_quota_mb = ? WHERE id = 2");
  for (const invalid of [-1, 1.5, 1048577]) assert.throws(() => updateQuota.run(invalid), /CHECK/);
  assert.throws(() => updateQuota.run(null), /NOT NULL/);
  assert.equal(getUser(1)!.status, 1); assert.equal(getUser(2)!.status, 1);
  assert.throws(() => db().$client.prepare("UPDATE users SET status = 2 WHERE id = 2").run(), /CHECK/);
  assert.throws(() => db().$client.prepare("UPDATE users SET status = NULL WHERE id = 2").run(), /NOT NULL/);
  assert.throws(() => db().$client.prepare("UPDATE users SET site_quick_jump = 2 WHERE id = 2").run(), /CHECK/);
  assert.throws(() => db().$client.prepare("UPDATE users SET site_quick_jump = NULL WHERE id = 2").run(), /NOT NULL/);
  assert.equal(updatePreferences(2, { siteQuickJump: true }).siteQuickJump, true);
  assert.equal(getUser(1)!.siteQuickJump, false);
  assert.throws(() => db().$client.prepare("UPDATE users SET certificate_access = 'invalid' WHERE id = 2").run(), /CHECK/);
  assert.throws(() => db().$client.prepare("UPDATE users SET certificate_access = NULL WHERE id = 2").run(), /NOT NULL/);
  assert.throws(() => listAdmin(2, "users", { q: "", page: 1 }), /仅管理员/);
  assert.throws(() => setCertificateAccess(2, 2, "enabled"), /仅管理员/);
  const insert = db().$client.prepare("INSERT INTO users (username, salt, verifier, role, space_name, space_icon, space_description, created_at, auth_ref) VALUES (?, 'salt', 'verifier', 'user', 'Batch account', 'mist', '', 1, ?)");
  const insertSite = db().$client.prepare("INSERT INTO sites (name, description, links, pinned, created_at, updated_at, user_id) VALUES (?, '', '[\"https://example.com\"]', 0, 1, 1, 2)");
  const insertCertificate = db().$client.prepare("INSERT INTO certificates (name, url, notify_email, created_at, updated_at, user_id) VALUES (?, 'https://example.com', 'alerts@example.com', 1, 1, 2)");
  for (let i = 0; i < 51; i++) {
    insert.run(`batch-${i}`, `ref-${i}`);
    insertSite.run(`batch-${i}`);
    insertCertificate.run(`batch-${i}`);
  }
  db().$client.prepare("UPDATE users SET email = 'Owner@Example.com', space_description = 'Personal space', totp_secret = 'private-totp-secret' WHERE id = 2").run();
  db().$client.prepare("UPDATE sites SET is_public = 1 WHERE id IN (SELECT id FROM sites WHERE user_id = 2 ORDER BY id LIMIT 2)").run();
  db().$client.exec("INSERT INTO categories (name, icon, user_id) VALUES ('Owner category', 'folder', 2), ('Another category', 'folder', 2), ('Admin category', 'folder', 1)");
  for (const section of ["users", "sites", "certificates"] as const) {
    const first = listAdmin(1, section, { q: "BATCH", page: 1 });
    const last = listAdmin(1, section, { q: "batch", page: 999 });
    assert.equal(first.total, 51); assert.equal(first.pageSize, 10); assert.equal(first.items.length, 10);
    assert.equal(last.page, 6); assert.equal(last.items.length, 1);
    const ids = [];
    for (let page = 1; page <= last.page; page++) {
      const result = listAdmin(1, section, { q: "batch", page });
      assert.equal(result.page, page); assert.equal(result.pageSize, 10);
      assert.equal(result.items.length, page === last.page ? 1 : 10);
      ids.push(...result.items.map((row) => row.id));
    }
    assert.equal(ids.length, 51); assert.equal(new Set(ids).size, 51);
    const empty = listAdmin(1, section, { q: "%_'", page: 999 });
    assert.equal(empty.total, 0); assert.equal(empty.page, 1); assert.deepEqual(empty.items, []);
  }
  const first = listAdmin(1, "users", { q: "BATCH", page: 1 });
  assert.ok(!JSON.stringify(first).includes("verifier")); assert.ok(!JSON.stringify(first).includes("authRef"));
  const byEmail = listAdmin(1, "users", { q: "OWNER@EXAMPLE.COM", page: 1 });
  assert.equal(byEmail.total, 1);
  const owner = byEmail.items[0] as AdminUser;
  assert.equal(owner.id, 2); assert.equal(owner.email, "Owner@Example.com");
  assert.equal(owner.spaceDescription, "Personal space"); assert.equal(owner.siteQuickJump, true); assert.equal(owner.twoFactorEnabled, true);
  assert.equal(owner.storageQuotaMb, 200); assert.equal(owner.storageUsedBytes, 0);
  assert.equal(owner.siteCount, 51); assert.equal(owner.publicSiteCount, 2); assert.equal(owner.categoryCount, 2); assert.equal(owner.certificateCount, 51);
  for (const secret of ["private-totp-secret", "totpSecret", "recoveryCodes", "salt", "verifier", "authRef"]) assert.ok(!JSON.stringify(byEmail).includes(secret), secret);
  const byId = listAdmin(1, "users", { q: "2", page: 999 });
  assert.ok(byId.items.some((user) => user.id === 2));
  assert.ok(!byId.items.some((user) => user.id === 12));
  const admin = listAdmin(1, "users", { q: "old-admin", page: 1 }).items[0] as AdminUser;
  assert.equal(admin.siteCount, 0); assert.equal(admin.publicSiteCount, 0); assert.equal(admin.categoryCount, 1); assert.equal(admin.certificateCount, 0);
  assert.equal(admin.email, ""); assert.equal(admin.twoFactorEnabled, false);
  setCertificateAccess(1, 1, "disabled"); setCertificateAccess(1, 2, "enabled");
  setStorageQuota(1, 1, 0); setStorageQuota(1, 2, 350);
  // A schema reconnect must not re-grant administrators or reset ordinary users.
  const globalDb = globalThis as typeof globalThis & { mistDbVersion?: number };
  globalDb.mistDbVersion = 7;
  assert.equal(getUser(1)!.certificateAccess, "disabled"); assert.equal(getUser(2)!.certificateAccess, "enabled");
  assert.equal(getUser(1)!.siteQuickJump, false); assert.equal(getUser(2)!.siteQuickJump, true);
  assert.equal(getUser(1)!.storageQuotaMb, 0); assert.equal(getUser(2)!.storageQuotaMb, 350);
  assert.deepEqual(db().$client.prepare("PRAGMA foreign_key_check").all(), []);
});
