import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { siteInput } from "../src/lib/validation";

test("public sites default to private, expose only browsing data and survive backup recovery", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mist-public-sites-"));
  process.env.DATABASE_PATH = join(directory, "vault.db");
  const { register, sessionFor, lockSession } = await import("../src/server/auth");
  const { db } = await import("../src/server/db");
  const { saveCategory, saveCredential, saveSite, getVault, getPublicVault, exportVault, recordSiteClick } = await import("../src/server/repository");
  const token = await register({ username: "owner", password: "public-test-password-2026", spaceName: "Space", spaceIcon: "mist", spaceDescription: "" }, true);
  const { userId, key } = sessionFor(token)!;
  const cache = globalThis as typeof globalThis & { mistDbVersion?: number };
  const categoryId = saveCategory({ name: "Private category" }, userId);
  const credentialId = saveCredential({ title: "Private credential", username: "private@example.com", password: "private-password" }, key, userId);
  const input = siteInput.parse({ name: "Visible", description: "Shared description", categoryId, credentialId, links: ["https://example.com", "https://example.org"], tags: [" 文档 ", "DevTools", "devtools"], totpSecret: "JBSWY3DPEHPK3PXP" });
  try {
    const id = saveSite(input, key, userId);
    assert.equal(getVault(userId).sites[0].isPublic, false);
    assert.deepEqual(getPublicVault().sites, []);
    cache.mistDbVersion = 0;
    assert.equal(getVault(userId).sites[0].isPublic, false);
    assert.throws(() => db().$client.prepare("UPDATE sites SET is_public = 2 WHERE id = ?").run(id), /CHECK/);
    for (const isPublic of ["true", 1, null]) assert.equal(siteInput.safeParse({ ...input, isPublic }).success, false);
    saveSite({ ...input, totpSecret: undefined, isPublic: true, pinned: true }, key, userId, id);
    recordSiteClick(id, input.links[0], userId);
    db().$client.prepare("UPDATE sites SET check_error = 'internal diagnostic' WHERE id = ?").run(id);
    const visible = getPublicVault();
    assert.equal(visible.sites.length, 1);
    assert.deepEqual(visible.sites[0].links, input.links);
    assert.deepEqual(visible.sites[0].tags, ["文档", "DevTools"]);
    assert.equal(visible.sites[0].description, input.description);
    assert.equal(visible.sites[0].credentialId, null);
    assert.equal(visible.sites[0].categoryId, null);
    assert.equal(visible.sites[0].hasTotp, false);
    assert.equal(visible.sites[0].pinned, false);
    assert.equal(visible.sites[0].lastClickedAt, null);
    assert.deepEqual([visible.credentials, visible.categories, visible.certificates], [[], [], []]);
    for (const secret of ["private@example.com", "Private category", "Private credential", "private-password", "totpSecret", "totpRef", "encrypted", "userId", "internal diagnostic"]) assert.ok(!JSON.stringify(visible).includes(secret), secret);
    saveSite({ ...input, totpSecret: undefined }, key, userId, id);
    assert.equal(getVault(userId).sites[0].isPublic, true);
    const backup = exportVault(userId);
    assert.equal(backup.sites[0].isPublic, true);
    saveSite({ ...input, totpSecret: undefined, isPublic: false }, key, userId, id);
    assert.deepEqual(getPublicVault().sites, []);
    lockSession(token);
    function restore(legacy: boolean) {
      const source = join(directory, legacy ? "old-backup.json" : "backup.json");
      const destination = join(directory, legacy ? "legacy.db" : "restored.db");
      const content = JSON.parse(JSON.stringify(backup));
      if (legacy) for (const site of content.sites) { delete site.isPublic; delete site.tags; }
      writeFileSync(source, JSON.stringify(content));
      const result = spawnSync(process.execPath, ["scripts/restore.mjs", source, destination], { cwd: resolve(__dirname, "../.."), encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr || result.stdout);
      process.env.DATABASE_PATH = destination; cache.mistDbVersion = 0;
    }
    restore(false);
    assert.equal(getPublicVault().sites.length, 1);
    assert.equal(getPublicVault().sites[0].isPublic, true);
    assert.deepEqual(getPublicVault().sites[0].tags, ["文档", "DevTools"]);
    restore(true);
    assert.deepEqual(getVault(userId).sites[0].tags, []);
    assert.deepEqual(getPublicVault().sites, []);
    assert.deepEqual(db().$client.prepare("PRAGMA foreign_key_check").all(), []);
  } finally { lockSession(token); db().$client.close(); }
});
