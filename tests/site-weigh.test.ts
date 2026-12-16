import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { siteInput } from "../src/lib/validation";

test("new sites use the inserted ID for zero or empty weights; edits preserve explicit zero and omitted weights", async () => {
  process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "mist-site-weigh-")), "vault.db");
  const { register, sessionFor, lockSession } = await import("../src/server/auth");
  const { saveSite, getVault, exportVault } = await import("../src/server/repository");
  const { db } = await import("../src/server/db");
  const token = await register({ username: "owner", password: "site-weigh-password-2026", spaceName: "Space", spaceIcon: "mist", spaceDescription: "" }, true);
  const { userId, key } = sessionFor(token)!;
  const input = { name: "Site", categoryId: null, credentialId: null, links: ["https://example.com"] };
  try {
    const deleted = saveSite(siteInput.parse(input), key, userId);
    db().$client.prepare("DELETE FROM sites WHERE id = ?").run(deleted);
    for (const weigh of [undefined, 0, "", "  ", null, 100, -20]) {
      const id = saveSite(siteInput.parse({ ...input, weigh }), key, userId);
      const expected = weigh === 100 || weigh === -20 ? weigh : id;
      assert.ok(id > deleted);
      assert.equal(getVault(userId).sites.find((site) => site.id === id)!.weigh, expected);
      assert.equal(exportVault(userId).sites.find((site) => site.id === id)!.weigh, expected);
    }
    const id = saveSite(siteInput.parse({ ...input, pinned: true, weigh: 25 }), key, userId);
    saveSite(siteInput.parse({ ...input, pinned: true, weigh: "" }), key, userId, id);
    assert.equal(getVault(userId).sites.find((site) => site.id === id)!.weigh, 25);
    saveSite(siteInput.parse({ ...input, pinned: true, weigh: 0 }), key, userId, id);
    assert.equal(getVault(userId).sites.find((site) => site.id === id)!.weigh, 0);
    saveSite(siteInput.parse({ ...input, pinned: true }), key, userId, id);
    const edited = getVault(userId).sites.find((site) => site.id === id)!;
    assert.equal(edited.weigh, 0);
    assert.equal(edited.pinned, true);
    for (const weigh of [1.5, "bad", 2147483648, -2147483649]) {
      assert.equal(siteInput.safeParse({ ...input, weigh }).success, false);
    }
  } finally { lockSession(token); }
});
