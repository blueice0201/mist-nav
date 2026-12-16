import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { categoryInput } from "../src/lib/validation";

test("new categories use their actual ID for zero or empty weights while explicit weights and edits are preserved", async () => {
  process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "mist-category-weigh-")), "vault.db");
  const { register, sessionFor, lockSession } = await import("../src/server/auth");
  const { saveCategory, deleteCategory, getVault } = await import("../src/server/repository");
  const token = await register({ username: "owner", password: "category-weigh-password-2026", spaceName: "Space", spaceIcon: "mist", spaceDescription: "" }, true);
  const { userId } = sessionFor(token)!;
  try {
    const deleted = saveCategory({ name: "Deleted" }, userId);
    deleteCategory(deleted, userId);
    for (const weigh of [undefined, 0, "", "  ", null, 100, -20]) {
      const id = saveCategory(categoryInput.parse({ name: "Category", weigh }), userId);
      const saved = getVault(userId).categories.find((category) => category.id === id)!;
      assert.ok(id > deleted);
      assert.equal(saved.weigh, weigh === 100 || weigh === -20 ? weigh : id);
    }
    const id = saveCategory({ name: "Editable", weigh: 25 }, userId);
    saveCategory(categoryInput.parse({ name: "Keep weight", weigh: "" }), userId, id);
    assert.equal(getVault(userId).categories.find((category) => category.id === id)!.weigh, 25);
    saveCategory({ name: "Zero weight", weigh: 0 }, userId, id);
    assert.equal(getVault(userId).categories.find((category) => category.id === id)!.weigh, 0);
    saveCategory({ name: "Preserve zero" }, userId, id);
    assert.equal(getVault(userId).categories.find((category) => category.id === id)!.weigh, 0);
  } finally { lockSession(token); }
});
