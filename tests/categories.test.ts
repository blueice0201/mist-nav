import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Category } from "../src/lib/types";
import { canReparentCategory, categoryPositions, descendantIds, flattenCategories, moveCategory } from "../src/lib/categories";
import { categoryIcons } from "../src/lib/category-icons";
import { categoryInput } from "../src/lib/validation";

test("category icons allow only the twenty built-in presets", () => {
  const input = { name: "Example" };
  assert.equal(categoryIcons.length, 20);
  assert.equal(new Set(categoryIcons.map(({ id }) => id)).size, 20);
  for (const { id } of categoryIcons) assert.equal(categoryInput.parse({ ...input, icon: id }).icon, id);
  assert.equal(categoryInput.parse(input).icon, undefined);
  assert.deepEqual(categoryInput.parse({ ...input, color: "#bf7f96" }), input);
  for (const icon of ["", null, 123, "custom", "https://example.com/icon.png", "data:image/svg+xml;base64,PHN2Zz4=", "<svg />"])
    assert.equal(categoryInput.safeParse({ ...input, icon }).success, false);
});

test("category movement preserves subtrees, sibling order and valid ancestry", () => {
  const rows: Category[] = [
    { id: 1, name: "Design", icon: "palette", parentId: null, weigh: 30 },
    { id: 2, name: "Tools", icon: "wrench", parentId: null, weigh: 20 },
    { id: 3, name: "Icons", icon: "image", parentId: 1, weigh: 0 },
    { id: 4, name: "SVG", icon: "code", parentId: 3, weigh: 0 },
  ];
  assert.deepEqual(flattenCategories(rows).map((row) => [row.category.id, row.depth]), [[1, 0], [3, 1], [4, 2], [2, 0]]);
  assert.deepEqual([...descendantIds(rows, 1)], [1, 3, 4]);
  assert.equal(moveCategory(rows, 1, { id: 4, position: "inside" }), rows);
  assert.equal(moveCategory(rows, 1, { id: 3, position: "after" }), rows);
  const reordered = moveCategory(rows, 2, { id: 1, position: "before" });
  assert.deepEqual(flattenCategories(reordered).map((row) => row.category.id), [2, 1, 3, 4]);
  assert.equal(moveCategory(rows, 1, { id: 2, position: "inside" }), rows);
  assert.equal(moveCategory(rows, 2, { id: 4, position: "inside" }), rows);
  assert.equal(canReparentCategory(rows, undefined, 4), false);
  assert.equal(canReparentCategory(rows, undefined, 3), true);
  assert.equal(canReparentCategory(rows, 1, 2), false);
  assert.equal(canReparentCategory(rows, 3, 2), true);
  assert.equal(canReparentCategory(rows, 3, 4), false);
  const nested = moveCategory(rows, 3, { id: 2, position: "inside" });
  assert.deepEqual(flattenCategories(nested).map((row) => [row.category.id, row.depth]), [[1, 0], [2, 0], [3, 1], [4, 2]]);
  const besideLeaf = moveCategory(rows, 2, { id: 4, position: "before" });
  assert.deepEqual(flattenCategories(besideLeaf).map((row) => [row.category.id, row.depth]), [[1, 0], [3, 1], [2, 2], [4, 2]]);
  const promoted = moveCategory(nested, 3, { id: null, position: "inside" });
  assert.equal(promoted.find((row) => row.id === 3)!.parentId, null);
  assert.equal(promoted.find((row) => row.id === 4)!.parentId, 3);
  assert.deepEqual(rows.map((row) => row.weigh), [30, 20, 0, 0]);
});

test("category ordering sorts each sibling group by weight before visiting its children", () => {
  const rows: Category[] = [
    { id: 6, name: "Leaf", icon: "folder", parentId: 3, weigh: 9999 },
    { id: 2, name: "Second root", icon: "folder", parentId: null, weigh: 10 },
    { id: 5, name: "Second child", icon: "folder", parentId: 1, weigh: 80 },
    { id: 4, name: "Other branch", icon: "folder", parentId: 2, weigh: 5000 },
    { id: 3, name: "First child", icon: "folder", parentId: 1, weigh: 80 },
    { id: 1, name: "First root", icon: "folder", parentId: null, weigh: 20 },
    { id: 7, name: "Last child", icon: "folder", parentId: 1, weigh: -10 },
  ];
  assert.deepEqual(flattenCategories(rows).map(({ category, depth }) => [category.id, depth]), [[1, 0], [3, 1], [6, 2], [5, 1], [7, 1], [2, 0], [4, 1]]);
});

test("category updates reject cycles and foreign parents; reorders are atomic and deletion promotes children", async () => {
  process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "mist-categories-")), "vault.db");
  const { register, sessionFor, lockSession } = await import("../src/server/auth");
  const { saveCategory, reorderCategories, deleteCategory, getVault, saveSite } = await import("../src/server/repository");
  const { db } = await import("../src/server/db");
  const { categories } = await import("../src/server/schema");
  const { eq } = await import("drizzle-orm");
  const { saveSiteSettings, getSiteSettings } = await import("../src/server/site-settings");
  const account = { username: "admin", password: "category-test-password-2026", spaceName: "Space", spaceIcon: "mist", spaceDescription: "" };
  const token = await register(account, true); const session = sessionFor(token)!;
  const input = { name: "Root" };
  const root = saveCategory({ ...input, weigh: 20 }, session.userId);
  assert.equal(getVault(session.userId).categories.find((row) => row.id === root)!.icon, "folder");
  for (const { id: icon } of categoryIcons) {
    saveCategory({ ...input, icon }, session.userId, root);
    assert.equal(getVault(session.userId).categories.find((row) => row.id === root)!.icon, icon);
  }
  saveCategory({ ...input, icon: "palette" }, session.userId, root);
  saveCategory(input, session.userId, root);
  assert.equal(getVault(session.userId).categories.find((row) => row.id === root)!.icon, "palette");
  const child = saveCategory({ ...input, name: "Child", parentId: root, weigh: 30 }, session.userId);
  const leaf = saveCategory({ ...input, name: "Leaf", parentId: child }, session.userId);
  const other = saveCategory({ ...input, name: "Other", weigh: 10 }, session.userId);
  const initial = categoryPositions(getVault(session.userId).categories);
  assert.throws(() => saveCategory({ name: "Fourth level", parentId: leaf }, session.userId), /最多支持 3 级/);
  assert.throws(() => saveCategory({ ...input, parentId: other }, session.userId, root), /最多支持 3 级/);
  assert.throws(() => saveCategory({ name: "Other", parentId: leaf }, session.userId, other), /最多支持 3 级/);
  assert.throws(() => saveCategory({ ...input, parentId: leaf }, session.userId, root), /子分类/);
  assert.throws(() => saveCategory({ ...input, parentId: root }, session.userId, root));
  assert.throws(() => db().update(categories).set({ parentId: leaf }).where(eq(categories.id, root)).run(), /cycle/);
  assert.deepEqual(categoryPositions(getVault(session.userId).categories), initial);
  assert.throws(() => reorderCategories(initial.map((row) => row.id === root ? { ...row, parentId: leaf } : row), session.userId));
  assert.throws(() => reorderCategories(initial.map((row) => row.id === root ? { ...row, parentId: other } : row), session.userId), /最多支持 3 级/);
  assert.throws(() => reorderCategories(initial.slice(1), session.userId));
  assert.throws(() => reorderCategories([...initial, initial[0]], session.userId));
  assert.deepEqual(categoryPositions(getVault(session.userId).categories), initial);
  const swapped = initial.map((row) => row.id === root ? { ...row, parentId: child } : row.id === child ? { ...row, parentId: null, weigh: 100 } : row);
  reorderCategories(swapped, session.userId);
  assert.equal(getVault(session.userId).categories.find((row) => row.id === root)!.parentId, child);
  assert.equal(getVault(session.userId).categories[0].id, child);
  assert.equal(getVault(session.userId).categories.find((row) => row.id === root)!.icon, "palette");
  const siteInput = { name: "Example", description: "", categoryId: root, credentialId: null, pinned: false, links: ["https://example.com"] };
  const site = saveSite({ ...siteInput, weigh: 20 }, session.key, session.userId);
  saveSite({ ...siteInput, name: "Higher", categoryId: leaf, weigh: 40 }, session.key, session.userId);
  saveSite({ ...siteInput, name: "Edited" }, session.key, session.userId, site);
  assert.equal(getVault(session.userId).sites[0].name, "Higher");
  assert.equal(getVault(session.userId).sites.find((row) => row.id === site)!.weigh, 20);
  deleteCategory(child, session.userId);
  const after = getVault(session.userId);
  assert.equal(after.categories.find((row) => row.id === root)!.parentId, null);
  assert.equal(after.categories.find((row) => row.id === leaf)!.parentId, null);
  assert.equal(after.sites.find((row) => row.id === site)!.categoryId, root);
  deleteCategory(root, session.userId);
  assert.equal(getVault(session.userId).sites.find((row) => row.id === site)!.categoryId, null);
  saveSiteSettings({ ...getSiteSettings(), registrationOpen: true });
  const secondToken = await register({ ...account, username: "second" }); const second = sessionFor(secondToken)!;
  assert.throws(() => saveCategory({ ...input, parentId: other }, second.userId), /不存在/);
  assert.throws(() => reorderCategories([{ id: other, parentId: null, weigh: 99 }], second.userId));
  assert.throws(() => deleteCategory(other, second.userId));
  assert.equal(getVault(second.userId).categories.length, 0);
  lockSession(token); lockSession(secondToken);
});
