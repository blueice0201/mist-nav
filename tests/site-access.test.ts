import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { siteInput } from "../src/lib/validation";

const input = { name: "Guarded", description: "Visible", categoryId: null, credentialId: null, links: ["https://example.com"], pinned: false, isPublic: true };

test("site access passwords stay hashed, gate clicks, and can be switched from admin", async () => {
  process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "mist-site-access-")), "vault.db");
  const { register, sessionFor, lockSession, AppError } = await import("../src/server/auth");
  const { db } = await import("../src/server/db");
  const { saveSite, getVault, getPublicVault } = await import("../src/server/repository");
  const { storedSiteAccessPassword, unlockOwnSite, unlockPublicSite } = await import("../src/server/site-access");
  const admin = await import("../src/server/admin");
  const token = await register({ username: "owner", password: "site-access-password-2026", spaceName: "Space", spaceIcon: "mist", spaceDescription: "" }, true);
  const session = sessionFor(token)!;
  const isError = (status: number) => (error: unknown) => error instanceof AppError && error.status === status;
  try {
    const parsed = siteInput.parse({ ...input, accessPassword: "open-sesame" });
    const id = saveSite(parsed, session.key, session.userId, undefined, await storedSiteAccessPassword(parsed.accessPassword));
    const visible = getPublicVault().sites[0];
    assert.equal(visible.hasAccessPassword, true);
    assert.equal(getVault(session.userId).sites[0].hasAccessPassword, true);
    for (const secret of ["open-sesame", "custom:"]) assert.equal(JSON.stringify(getPublicVault()).includes(secret), false, secret);
    const storedRow = db().$client.prepare("SELECT access_password FROM sites WHERE id = ?").get(id) as { access_password: string };
    assert.match(storedRow.access_password, /^custom:/);
    await assert.rejects(() => unlockPublicSite(id, "wrong-password"), isError(400));
    assert.deepEqual(await unlockPublicSite(id, "open-sesame"), { ok: true });
    assert.deepEqual(await unlockOwnSite(id, session.userId, "open-sesame"), { ok: true });
    saveSite(siteInput.parse({ ...input, name: "Renamed" }), session.key, session.userId, id);
    assert.equal(getVault(session.userId).sites[0].hasAccessPassword, true);
    const adminInput = { name: "Renamed", description: "Visible", categoryId: null, links: input.links, pinned: false, isPublic: true, weigh: 0 };
    admin.updateAdminSite(1, id, adminInput, null);
    assert.equal(getVault(session.userId).sites[0].hasAccessPassword, false);
    assert.equal(admin.getAdminSite(1, id).site.hasAccessPassword, false);
    assert.deepEqual(await unlockPublicSite(id, "open-sesame"), { ok: true });
    const stored = await storedSiteAccessPassword("admin-secret");
    admin.updateAdminSite(1, id, { ...adminInput, isPublic: false }, stored);
    assert.equal(admin.getAdminSite(1, id).site.hasAccessPassword, true);
    assert.equal(getPublicVault().sites.length, 0);
    await assert.rejects(() => unlockPublicSite(id, "admin-secret"), isError(404));
    assert.deepEqual(await unlockOwnSite(id, session.userId, "admin-secret"), { ok: true });
  } finally { lockSession(token); db().$client.close(); }
});
