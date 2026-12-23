import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { siteCollections } from "../src/lib/sites";

test("archiving preserves site data, isolates collections, pauses probes and survives offline recovery", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mist-site-archive-"));
  process.env.DATABASE_PATH = join(directory, "vault.db");
  const { register, sessionFor, lockSession } = await import("../src/server/auth");
  const { db } = await import("../src/server/db");
  const { updateAdminSite } = await import("../src/server/admin");
  const { monitorSites } = await import("../src/server/monitor");
  const { exportVault, getPublicVault, getVault, recordSiteClick, requireSite, saveCategory, saveCredential, saveSite, setSiteArchived } = await import("../src/server/repository");
  const token = await register({ username: "owner", password: "archive-test-password-123", spaceName: "Space", spaceIcon: "mist", spaceDescription: "" }, true);
  const { key, userId } = sessionFor(token)!;
  const cache = globalThis as typeof globalThis & { mistDbVersion?: number };
  const categoryId = saveCategory({ name: "Old projects" }, userId);
  const credentialId = saveCredential({ title: "Old login", username: "old-account", password: "secret" }, key, userId);
  const input = { name: "Legacy site", description: "Old note", categoryId, credentialId, links: ["https://example.com", "https://example.org"], pinned: true, isPublic: true, monitor: true };
  const id = saveSite(input, key, userId);
  const other = saveSite({ ...input, name: "Current site", categoryId: null, credentialId: null, links: ["https://example.net"], pinned: false, isPublic: false }, key, userId);
  try {
    assert.equal(requireSite(id, userId).archivedAt, null);
    assert.deepEqual(getPublicVault().sites.map((site) => site.id), [id]);

    recordSiteClick(id, input.links[0], userId);
    const before = requireSite(id, userId);
    assert.throws(() => setSiteArchived(id, true, userId + 1), /站点不存在/);
    const archive = setSiteArchived(id, true, userId);
    assert.ok(archive.archivedAt !== null);
    assert.deepEqual(setSiteArchived(id, true, userId), archive);
    const archived = requireSite(id, userId);
    assert.deepEqual(archived, { ...before, archivedAt: archive.archivedAt, isPublic: false, pinned: false, updatedAt: archive.archivedAt });
    assert.throws(() => updateAdminSite(userId, id, { name: input.name, description: input.description, categoryId, links: input.links, pinned: false, isPublic: true, weigh: 0 }), /请先取消归档/);
    assert.deepEqual(getPublicVault().sites, []);

    const vault = getVault(userId);
    for (const view of ["all", "pinned", "uncategorized", categoryId] as const) {
      assert.deepEqual(siteCollections(vault, view, "old-account", "default"), { pinned: [], mainSites: [] });
    }
    assert.deepEqual(siteCollections(vault, "all", "", "default").mainSites.map((site) => site.id), [other]);
    assert.deepEqual(siteCollections(vault, "archived", "old-account", "default").mainSites.map((site) => site.id), [id]);
    assert.deepEqual(siteCollections(vault, "archived", "current", "default").mainSites, []);

    const probed: string[] = [];
    const probe = async (url: string) => { probed.push(url); };
    assert.deepEqual(await monitorSites({ site: probe }), { checked: 1, abnormal: 0 });
    assert.deepEqual(probed, ["https://example.net"]);
    assert.deepEqual(requireSite(id, userId), archived);
    const backup = exportVault(userId);
    assert.equal(backup.version, 5);
    assert.equal(backup.sites.find((site) => site.id === id)?.archivedAt, archived.archivedAt);

    assert.equal(setSiteArchived(id, false, userId).archivedAt, null);
    const active = requireSite(id, userId);
    assert.deepEqual(active, { ...archived, archivedAt: null, checkedAt: null, checkError: "", status: 0, updatedAt: active.updatedAt });
    assert.deepEqual(siteCollections(getVault(userId), categoryId, "", "default").mainSites.map((site) => site.id), [id]);
    assert.deepEqual(await monitorSites({ site: probe }), { checked: 1, abnormal: 0 });
    assert.equal(requireSite(id, userId).status, 1);
    const checkedAt = requireSite(id, userId).checkedAt;

    probed.length = 0;
    const summary = await monitorSites({ now: () => (checkedAt ?? 0) + 3 * 86400000, site: async (url) => {
      probed.push(url);
      if (url === input.links[0]) setSiteArchived(id, true, userId);
    } });
    assert.deepEqual(summary, { checked: 1, abnormal: 0 });
    assert.deepEqual(probed, [input.links[0], "https://example.net"]);
    assert.equal(requireSite(id, userId).checkedAt, checkedAt);

    for (const legacy of [false, true]) {
      const content = structuredClone(backup);
      const source = join(directory, legacy ? "legacy.json" : "export.json");
      const destination = join(directory, legacy ? "legacy-restored.db" : "restored.db");
      if (legacy) { content.version = 4; for (const site of content.sites) Reflect.deleteProperty(site, "archivedAt"); }
      writeFileSync(source, JSON.stringify(content));
      const result = spawnSync(process.execPath, ["scripts/restore.mjs", source, destination], { cwd: resolve(__dirname, "../.."), encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr || result.stdout);
      process.env.DATABASE_PATH = destination; cache.mistDbVersion = 0;
      const recovered = getVault(userId).sites.find((site) => site.name === input.name)!;
      assert.equal(recovered.archivedAt, legacy ? null : archive.archivedAt);
      assert.equal(recovered.isPublic, false);
      assert.equal(recovered.pinned, false);
      assert.equal(recovered.clickCount, 1);
      assert.ok(recovered.categoryId !== null && recovered.credentialId !== null);
      assert.deepEqual(getPublicVault().sites, []);
      assert.deepEqual(db().$client.pragma("foreign_key_check"), []);
    }
  } finally { lockSession(token); db().$client.close(); }
});
