import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { siteCollections } from "../src/lib/sites";
import type { Site, VaultData } from "../src/lib/types";

test("pins stay above every category and also appear in their own category results", () => {
  const site = (id: number, categoryId: number | null, pinned = false) => ({ id, name: `Site ${id}`, categoryId, pinned, weigh: 0, links: ["https://example.com"], tags: [], description: "", credentialId: null, clickCount: id, updatedAt: id, isPublic: false, monitor: false, archivedAt: null, createdAt: 0, lastClickedAt: null, status: 0, checkedAt: null, checkError: "", hasTotp: false, loginUsername: "", hasLoginPassword: false, hasAccessPassword: false } satisfies Site);
  const data: VaultData = { categories: [{ id: 1, parentId: null, name: "Work", icon: "folder", weigh: 0 }, { id: 2, parentId: 1, name: "Child", icon: "folder", weigh: 0 }], credentials: [], certificates: [], sites: [site(1, 1, true), site(2, 2), site(3, null, true), site(4, null), site(5, 1)] };
  for (const sort of ["default", "weigh", "name", "clicks", "updated"]) {
    for (const filter of ["all", "uncategorized", 1, 2, 99] as const) {
      const result = siteCollections(data, filter, "", sort);
      assert.deepEqual(new Set(result.pinned.map((row) => row.id)), new Set([1, 3]));
    }
  }
  assert.deepEqual(siteCollections(data, "all", "", "default").mainSites.map((row) => row.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(siteCollections(data, 1, "", "default").mainSites.map((row) => row.id), [1, 2, 5]);
  assert.deepEqual(siteCollections(data, 2, "", "default").mainSites.map((row) => row.id), [2]);
  assert.deepEqual(siteCollections(data, "uncategorized", "", "default").mainSites.map((row) => row.id), [3, 4]);
  assert.deepEqual(siteCollections(data, "pinned", "", "default").mainSites, []);
  const search = siteCollections(data, 2, "SITE 3", "clicks");
  assert.deepEqual(search.pinned.map((row) => row.id), [3]);
  assert.deepEqual(search.mainSites, []);
  assert.deepEqual(siteCollections(data, 1, "missing", "default"), { pinned: [], mainSites: [] });
});

test("pins always sort by descending weigh while the remaining sites follow the selected sort", () => {
  const site = (id: number, name: string, weigh: number, clickCount: number, updatedAt: number, pinned = false): Site => ({ id, name, weigh, clickCount, updatedAt, pinned, isPublic: false, monitor: false, archivedAt: null, categoryId: null, links: [], tags: [], description: "", credentialId: null, createdAt: 0, lastClickedAt: null, status: 1, checkedAt: null, checkError: "", hasTotp: false, loginUsername: "", hasLoginPassword: false, hasAccessPassword: false });
  const data: VaultData = { categories: [], credentials: [], certificates: [], sites: [
    site(3, "A", 10, 90, 30, true),
    site(2, "C", 40, 10, 90, true),
    site(1, "B", 40, 30, 10, true),
    site(4, "C", 20, 30, 10),
    site(5, "A", 10, 20, 30),
    site(6, "B", 30, 10, 20),
  ] };
  const expectedMain = { default: [1, 2, 6, 4, 3, 5], weigh: [1, 2, 6, 4, 3, 5], name: [3, 5, 1, 6, 2, 4], clicks: [3, 1, 4, 5, 2, 6], updated: [2, 3, 5, 6, 1, 4] };
  for (const [sort, expected] of Object.entries(expectedMain)) {
    for (const filter of ["all", "uncategorized", "pinned", 99] as const) {
      const result = siteCollections(data, filter, "", sort);
      assert.deepEqual(result.pinned.map((row) => row.id), [1, 2, 3], `pins: ${sort}, ${filter}`);
      assert.deepEqual(result.mainSites.map((row) => row.id), filter === "all" || filter === "uncategorized" ? expected : [], `main: ${sort}, ${filter}`);
    }
  }
});

test("pin limits cover create, edit and direct writes, stay per user, and free slots on unpin or delete", async () => {
  process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "mist-pins-")), "vault.db");
  const { register, sessionFor, lockSession } = await import("../src/server/auth");
  const { getSiteSettings, saveSiteSettings } = await import("../src/server/site-settings");
  const { getVault, saveSite, setSitePinned, exportVault } = await import("../src/server/repository");
  const { db } = await import("../src/server/db");
  const { sites } = await import("../src/server/schema");
  const { eq } = await import("drizzle-orm");
  const account = { username: "admin", password: "pin-test-password-2026", spaceName: "Pins", spaceIcon: "mist", spaceDescription: "" };
  const token = await register(account, true); const session = sessionFor(token)!;
  const input = { name: "Site", description: "", categoryId: null, credentialId: null, links: ["https://example.com"], pinned: false };
  const ids = Array.from({ length: 6 }, (_, index) => saveSite({ ...input, name: `Site ${index}` }, session.key, session.userId));
  ids.slice(0, 5).forEach((id) => setSitePinned(id, true, session.userId));
  const limited = (error: unknown) => error instanceof Error && /最多置顶 5/.test(error.message) && (error as { status?: number }).status === 409;
  assert.throws(() => setSitePinned(ids[5], true, session.userId), limited);
  assert.throws(() => saveSite({ ...input, pinned: true, newCredential: { title: "Rolled back", username: "" } }, session.key, session.userId), limited);
  assert.equal(getVault(session.userId).credentials.length, 0);
  assert.throws(() => saveSite({ ...input, pinned: true }, session.key, session.userId, ids[5]), limited);
  assert.throws(() => db().update(sites).set({ pinned: true }).where(eq(sites.id, ids[5])).run(), /Site pin limit exceeded/);
  assert.throws(() => db().insert(sites).values({ ...input, pinned: true, userId: session.userId, createdAt: 1, updatedAt: 1 }).run(), /Site pin limit exceeded/);
  setSitePinned(ids[0], true, session.userId); // Idempotent even when full.
  saveSite({ ...input, name: "Changed", pinned: true }, session.key, session.userId, ids[0]);
  const before = getVault(session.userId).sites.find((row) => row.id === ids[0])!;
  setSitePinned(ids[0], false, session.userId);
  assert.deepEqual(getVault(session.userId).sites.find((row) => row.id === ids[0]), { ...before, pinned: false });
  setSitePinned(ids[5], true, session.userId);
  db().delete(sites).where(eq(sites.id, ids[1])).run();
  setSitePinned(ids[0], true, session.userId);
  assert.equal(exportVault(session.userId).sites.filter((row) => row.pinned).length, 5);
  saveSiteSettings({ ...getSiteSettings(), registrationOpen: true });
  const otherToken = await register({ ...account, username: "other" }); const other = sessionFor(otherToken)!;
  const otherId = saveSite({ ...input, pinned: true }, other.key, other.userId);
  assert.equal(getVault(other.userId).sites.filter((row) => row.pinned).length, 1);
  assert.throws(() => setSitePinned(ids[0], false, other.userId), /站点不存在/);
  assert.throws(() => setSitePinned(otherId, false, session.userId), /站点不存在/);
  lockSession(token); lockSession(otherToken);
});
