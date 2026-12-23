import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { parseBitwardenExport } from "../src/lib/bitwarden-import";

const secret = "import-test-password";
const totp = "JBSWY3DPEHPK3PXP";

function loginItem(overrides: Record<string, unknown> = {}) {
  return {
    id: "item-1", type: 1, favorite: false, name: "星雨图库", notes: null,
    login: { username: "18953932068", password: secret, totp: null, uris: [
      { uri: "https://ai2.newimagex.com/VotOgBMafZ.php" },
      { uri: "http://ai2.test.com/VotOgBMafZ.php" },
      { uri: "https://ai.newimagex.com/VotOgBMafZ.php" },
    ] },
    ...overrides,
  };
}

test("bitwarden export without a folder or totp becomes one site preview", () => {
  const parsed = parseBitwardenExport({ encrypted: false, folders: [], items: [loginItem()] });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.preview.created.length, 1);
  assert.equal(parsed.preview.skipped.length, 0);
  assert.equal(parsed.preview.needsAccountKey, true);
  assert.equal(parsed.preview.created[0].name, "星雨图库");
  assert.equal(parsed.preview.created[0].username, "18953932068");
  assert.equal(parsed.preview.created[0].description, "");
  assert.equal(parsed.preview.created[0].hasPassword, true);
  assert.equal(parsed.preview.created[0].totp, "empty");
  assert.deepEqual(parsed.preview.created[0].links, [
    "https://ai2.newimagex.com/VotOgBMafZ.php",
    "http://ai2.test.com/VotOgBMafZ.php",
    "https://ai.newimagex.com/VotOgBMafZ.php",
  ]);
  assert.equal(JSON.stringify(parsed.preview).includes(secret), false);
  assert.equal(parsed.sites[0].password, secret);
});

test("invalid totp still previews the site and folders stay out of the result", () => {
  const parsed = parseBitwardenExport({
    encrypted: false,
    folders: [{ id: "folder-1", name: "测试" }],
    items: [loginItem({ folderId: "folder-1", notes: "后台入口", login: { username: "18953932068", password: secret, totp: "12580", uris: [{ uri: "https://example.com" }] } }), { type: 2, name: "备忘", notes: "不要导入", secureNote: { type: 0 } }],
  });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.preview.created.length, 1);
  assert.equal(parsed.preview.created[0].description, "后台入口");
  assert.equal(parsed.preview.created[0].totp, "empty");
  assert.match(parsed.preview.created[0].warnings.join("\n"), /验证器已留空/);
  assert.equal(parsed.sites[0].totpSecret, "");
  assert.equal(parsed.preview.skipped.length, 1);
  assert.equal(parsed.preview.skipped[0].reason, "不导入安全笔记");
  assert.equal(JSON.stringify(parsed.preview).includes("12580"), false);
});

test("bitwarden import rejects encrypted files and entries that cannot become sites", () => {
  assert.equal(parseBitwardenExport({ encrypted: true, items: [] }).ok, false);
  assert.equal(parseBitwardenExport({ items: [] }).ok, false);
  const parsed = parseBitwardenExport({ encrypted: false, items: [
    loginItem({ name: "没有网址", login: { username: "a", password: "b", totp: null, uris: [{ uri: "android://example" }] } }),
    loginItem({ name: "用户名过长", login: { username: "u".repeat(321), password: "b", totp: null, uris: [{ uri: "https://example.com" }] } }),
    loginItem({ deletedDate: "2026-01-01T00:00:00.000Z" }),
  ] });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.preview.skipped.map((item) => item.reason), ["没有可用的 HTTP / HTTPS 网址", "用户名超过 320 字", "已删除"]);
  assert.equal(parsed.preview.needsAccountKey, false);
});

test("bitwarden import writes login fields for the selected user and leaves categories empty", async () => {
  process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "mist-bitwarden-import-")), "vault.db");
  const { register, sessionFor } = await import("../src/server/auth");
  const { db } = await import("../src/server/db");
  const { users, categories } = await import("../src/server/schema");
  const { getVault, revealSiteLogin, revealSiteTotp, exportVault, importBitwardenSites } = await import("../src/server/repository");
  const { unwrapPasswordKeyAsync } = await import("../src/server/password-reset-key-async");
  const { runBitwardenImport } = await import("../src/server/bitwarden-import");
  const { getUser } = await import("../src/server/auth");
  const token = await register({ username: "owner", password: "bitwarden-import-test-password", spaceName: "Space", spaceIcon: "mist", spaceDescription: "" }, true);
  const session = sessionFor(token)!;
  const document = { encrypted: false, folders: [{ id: "folder-1", name: "测试" }], items: [loginItem({ notes: "备注", login: { username: " 18953932068 ", password: secret, totp, uris: [{ uri: "https://example.com/a" }] } })] };
  const deps = {
    user: async (id: number) => getUser(id) ?? null,
    accountKey: unwrapPasswordKeyAsync,
    save: async (ownerId: number, key: Uint8Array, prepared: Parameters<typeof importBitwardenSites>[2]) => importBitwardenSites(ownerId, key, prepared),
  };
  const preview = await runBitwardenImport({ userId: session.userId, commit: false, document }, deps);
  assert.equal(preview.ok, true);
  if (!preview.ok || !("created" in preview.body)) return;
  assert.equal(preview.body.canCommit, true);
  assert.equal(preview.body.created[0].username, "18953932068");
  assert.equal(preview.body.created[0].totp, "saved");
  assert.equal(JSON.stringify(preview.body).includes(secret), false);
  assert.equal(JSON.stringify(preview.body).includes(totp), false);

  const committed = await runBitwardenImport({ userId: session.userId, commit: true, document }, deps);
  assert.equal(committed.ok, true);
  if (!committed.ok || !("imported" in committed.body)) return;
  assert.equal(committed.body.imported, 1);
  const vault = getVault(session.userId);
  assert.equal(vault.categories.length, 0);
  assert.equal(db().select().from(categories).all().length, 0);
  const site = vault.sites[0];
  assert.equal(site.name, "星雨图库");
  assert.equal(site.description, "备注");
  assert.equal(site.categoryId, null);
  assert.equal(site.loginUsername, "18953932068");
  assert.equal(site.hasLoginPassword, true);
  assert.equal(site.hasTotp, true);
  assert.equal(site.isPublic, false);
  assert.equal(site.pinned, false);
  assert.equal(revealSiteLogin(site.id, session.key, session.userId).password, secret);
  assert.equal(revealSiteTotp(site.id, session.key, session.userId).code.length, 6);
  assert.equal(JSON.stringify(exportVault(session.userId)).includes(secret), false);

  db().update(users).set({ passwordResetKey: "" }).where(eq(users.id, session.userId)).run();
  const blocked = await runBitwardenImport({ userId: session.userId, commit: false, document }, deps);
  assert.equal(blocked.ok, true);
  if (!blocked.ok || !("canCommit" in blocked.body)) return;
  assert.equal(blocked.body.canCommit, false);
  const refused = await runBitwardenImport({ userId: session.userId, commit: true, document }, deps);
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.status, 409);
  assert.equal(getVault(session.userId).sites.length, 1);
});
