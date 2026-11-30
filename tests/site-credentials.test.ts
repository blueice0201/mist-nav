import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { siteInput } from "../src/lib/validation";

test("site forms create and edit shared credentials atomically, with encrypted passwords and ownership checks", async () => {
  process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "mist-site-credentials-")), "vault.db");
  const { register, sessionFor, lockSession } = await import("../src/server/auth");
  const { db } = await import("../src/server/db");
  const { users, credentials } = await import("../src/server/schema");
  const { saveSite, saveCredential, getVault, revealCredential, revealSiteLogin, exportVault, getPublicVault } = await import("../src/server/repository");
  const token = await register({ username: "owner", password: "site-credentials-test-password", spaceName: "Space", spaceIcon: "mist", spaceDescription: "" }, true);
  const { userId, key } = sessionFor(token)!;
  const base = siteInput.parse({ name: "Example", categoryId: null, credentialId: null, links: ["https://example.com"] });
  try {
    const id = saveSite(siteInput.parse({ ...base, credential: { username: " first@example.com ", password: "original-site-password" } }), key, userId);
    const created = getVault(userId).sites.find((site) => site.id === id)!;
    assert.equal(created.credentialId, null);
    assert.equal(created.loginUsername, "first@example.com");
    assert.equal(created.hasLoginPassword, true);
    assert.equal(getVault(userId).credentials.length, 0);
    assert.equal(revealSiteLogin(id, key, userId).password, "original-site-password");
    assert.ok(!JSON.stringify(exportVault(userId)).includes("original-site-password"));

    saveSite(siteInput.parse({ ...base, credential: { username: "changed@example.com", password: "changed-site-password" } }), key, userId, id);
    assert.equal(getVault(userId).credentials.length, 0);
    assert.equal(getVault(userId).sites.find((site) => site.id === id)!.loginUsername, "changed@example.com");
    assert.equal(revealSiteLogin(id, key, userId).password, "changed-site-password");
    saveSite(siteInput.parse({ ...base, credential: { username: "account-only" } }), key, userId, id);
    assert.equal(revealSiteLogin(id, key, userId).password, "changed-site-password");
    saveSite({ ...base, name: "Renamed" }, key, userId, id);
    assert.equal(getVault(userId).sites.find((site) => site.id === id)!.loginUsername, "account-only");
    assert.throws(() => saveSite({ ...base, name: "Renamed", totpSecret: "invalid", credential: { username: "rolled-back", password: "rolled-back-password" } }, key, userId, id));
    assert.equal(getVault(userId).sites.find((site) => site.id === id)!.loginUsername, "account-only");
    assert.equal(revealSiteLogin(id, key, userId).password, "changed-site-password");
    assert.throws(() => saveSite({ ...base, name: "Rolled", totpSecret: "invalid", credential: { username: "rolled-back-new" } }, key, userId));
    assert.equal(getVault(userId).credentials.length, 0);
    assert.equal(getVault(userId).sites.length, 1);

    const credentialId = saveCredential({ title: "Example账号", username: "shared@example.com", password: "shared-password" }, key, userId);
    saveSite({ ...base, name: "Renamed", credentialId }, key, userId, id);
    assert.equal(getVault(userId).sites.find((site) => site.id === id)!.credentialId, credentialId);
    assert.equal(getVault(userId).sites.find((site) => site.id === id)!.loginUsername, "shared@example.com");
    assert.equal(revealSiteLogin(id, key, userId).password, "shared-password");
    assert.equal(revealCredential(credentialId, key, userId, "password").password, "shared-password");
    const otherSite = saveSite({ ...base, name: "Other", credentialId }, key, userId);
    assert.equal(revealSiteLogin(otherSite, key, userId).password, "shared-password");
    const linked = { ...base, name: "Renamed", credentialId };
    saveSite(siteInput.parse({ ...linked, credential: { username: "changed@example.com", password: "changed-site-password" } }), key, userId, id);
    assert.equal(getVault(userId).credentials.length, 1);
    assert.equal(getVault(userId).credentials[0].title, "Example账号");
    assert.equal(getVault(userId).credentials[0].username, "shared@example.com");
    assert.equal(getVault(userId).sites.find((site) => site.id === id)!.loginUsername, "changed@example.com");
    assert.equal(revealSiteLogin(id, key, userId).password, "changed-site-password");
    assert.equal(revealSiteLogin(otherSite, key, userId).password, "shared-password");
    assert.equal(revealCredential(credentialId, key, userId, "password").password, "shared-password");

    saveSite(siteInput.parse({ ...linked, credential: { username: "account-only" } }), key, userId, id);
    assert.equal(revealSiteLogin(id, key, userId).password, "changed-site-password");
    assert.equal(revealCredential(credentialId, key, userId, "password").password, "shared-password");
    saveSite({ ...linked, name: "Renamed again" }, key, userId, id);
    assert.equal(getVault(userId).sites.find((site) => site.id === id)!.loginUsername, "account-only");
    assert.equal(getVault(userId).credentials[0].username, "shared@example.com");

    assert.throws(() => saveSite({ ...linked, name: "Renamed again", totpSecret: "invalid", credential: { username: "rolled-back", password: "rolled-back-password" } }, key, userId, id));
    assert.equal(getVault(userId).sites.find((site) => site.id === id)!.loginUsername, "account-only");
    assert.equal(revealSiteLogin(id, key, userId).password, "changed-site-password");
    assert.equal(revealCredential(credentialId, key, userId, "password").password, "shared-password");

    const user = db().select().from(users).where(eq(users.id, userId)).get()!;
    const otherId = db().insert(users).values({ ...user, id: undefined, username: "other" }).returning({ id: users.id }).get()!.id;
    assert.throws(() => saveSite({ ...linked, name: "Renamed again", credential: { username: "forbidden", password: "forbidden" } }, key, otherId), /凭据不存在/);
    assert.equal(revealCredential(credentialId, key, userId, "password").password, "shared-password");
    assert.equal(revealSiteLogin(id, key, userId).password, "changed-site-password");
    assert.ok(!db().select().from(credentials).where(eq(credentials.id, credentialId)).get()!.encrypted.includes("changed-site-password"));
    assert.ok(!db().select().from(credentials).where(eq(credentials.id, credentialId)).get()!.encrypted.includes("shared-password"));

    saveSite(siteInput.parse({ ...linked, name: "Renamed again", credential: { username: "", password: "" } }), key, userId, id);
    assert.equal(getVault(userId).sites.find((site) => site.id === id)!.loginUsername, "");
    assert.equal(getVault(userId).sites.find((site) => site.id === id)!.hasLoginPassword, false);
    assert.throws(() => revealSiteLogin(id, key, userId), /未保存登录信息/);
    assert.equal(revealCredential(credentialId, key, userId, "password").password, "shared-password");
    saveSite({ ...base, name: "Unlinked", credentialId: null }, key, userId, id);
    saveSite({ ...base, name: "Restored", credentialId }, key, userId, id);
    db().delete(credentials).where(eq(credentials.id, credentialId)).run();
    const kept = getVault(userId).sites.find((site) => site.id === id)!;
    assert.equal(kept.credentialId, null);
    assert.equal(kept.loginUsername, "shared@example.com");
    assert.equal(revealSiteLogin(id, key, userId).password, "shared-password");
    assert.equal(revealSiteLogin(otherSite, key, userId).password, "shared-password");
    const withoutCredential = saveSite(base, key, userId);
    assert.equal(getVault(userId).sites.find((site) => site.id === withoutCredential)!.credentialId, null);
    const publicId = saveSite(siteInput.parse({ ...base, name: "Public login", isPublic: true, credential: { username: "hidden-login", password: "hidden-login-password" } }), key, userId);
    assert.equal(getVault(userId).sites.find((site) => site.id === publicId)!.credentialId, null);
    assert.ok(!JSON.stringify(getPublicVault()).includes("hidden-login"));
    assert.equal(siteInput.safeParse({ ...base, credential: { username: "x", password: "a".repeat(4097) } }).success, false);
    assert.equal(siteInput.safeParse({ ...base, credential: { username: "x" }, newCredential: { title: "Duplicate", username: "x" } }).success, false);
  } finally { lockSession(token); }
});
