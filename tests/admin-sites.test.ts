import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { eq } from "drizzle-orm";
import { adminSiteInput } from "../src/lib/admin";
import { siteInput } from "../src/lib/validation";

const input = { name: "Example", description: "Original", categoryId: null, links: ["https://example.com"], pinned: false, isPublic: false, weigh: 10 };

test("admin site changes respect owner categories and pin limits, preserve secrets and clear deleted click history", async () => {
  process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "mist-admin-sites-")), "vault.db");
  const { db } = await import("../src/server/db");
  const { sites, siteClicks, credentials } = await import("../src/server/schema");
  const auth = await import("../src/server/auth");
  const admin = await import("../src/server/admin");
  const repo = await import("../src/server/repository");
  const settings = await import("../src/server/site-settings");
  const profile = { password: "TestPassword2026", spaceName: "Space", spaceIcon: "mist", spaceDescription: "" };
  const root = await auth.register({ ...profile, username: "root" }, true);
  settings.saveSiteSettings({ ...settings.getSiteSettings(), registrationOpen: true });
  const member = await auth.register({ ...profile, username: "member" });
  const session = auth.sessionFor(member)!;
  const ownerId = session.userId;
  const isError = (status: number) => (error: unknown) => error instanceof auth.AppError && error.status === status;
  try {
    const ownCategory = repo.saveCategory({ name: "Owner category" }, ownerId);
    const adminCategory = repo.saveCategory({ name: "Admin category" }, 1);
    const credentialId = repo.saveCredential({ title: "Credential", username: "member", password: "SavedSecret2026" }, session.key, ownerId);
    const id = repo.saveSite(siteInput.parse({ ...input, credentialId, totpSecret: "JBSWY3DPEHPK3PXP" }), session.key, ownerId);
    repo.recordSiteClick(id, input.links[0], ownerId);
    db().update(sites).set({ status: 1, checkedAt: 123, checkError: "previous" }).where(eq(sites.id, id)).run();
    const before = db().select().from(sites).where(eq(sites.id, id)).get()!;
    const detail = admin.getAdminSite(1, id);
    assert.deepEqual(detail.categories.map((category) => category.id), [ownCategory]);
    assert.equal(detail.site.ownerUsername, "member");
    for (const field of ["totpSecret", "totpRef", "encrypted", "SavedSecret2026"]) assert.ok(!JSON.stringify(detail).includes(field));
    for (const extra of [{ userId: 1 }, { credentialId: null }, { totpSecret: "" }, { status: 1 }, { archived: "true" }, { archivedAt: 1 }]) {
      assert.equal(adminSiteInput.safeParse({ ...input, ...extra }).success, false);
    }
    assert.equal(adminSiteInput.safeParse({ ...input, links: ["javascript:alert(1)"] }).success, false);
    assert.equal(adminSiteInput.safeParse({ ...input, weigh: 0.5 }).success, false);
    assert.throws(() => admin.getAdminSite(ownerId, id), isError(403));
    assert.throws(() => admin.updateAdminSite(ownerId, id, input), isError(403));
    assert.throws(() => admin.deleteAdminSite(ownerId, id), isError(403));
    assert.throws(() => admin.updateAdminSite(1, id, { ...input, categoryId: adminCategory }), isError(404));
    assert.equal(db().select().from(sites).where(eq(sites.id, id)).get()!.name, input.name);
    const updated = { ...input, name: "Updated", description: "Updated note", tags: ["开发工具"], categoryId: ownCategory, isPublic: true, weigh: -3 };
    admin.updateAdminSite(1, id, updated);
    const unchangedLinks = db().select().from(sites).where(eq(sites.id, id)).get()!;
    assert.equal(unchangedLinks.checkedAt, 123); assert.equal(unchangedLinks.status, 1);
    admin.updateAdminSite(1, id, { ...updated, links: ["https://example.org", "https://example.net"] });
    const after = db().select().from(sites).where(eq(sites.id, id)).get()!;
    for (const field of ["userId", "credentialId", "totpSecret", "totpRef", "hasTotp", "clickCount", "lastClickedAt", "createdAt"] as const) assert.equal(after[field], before[field], field);
    assert.equal(after.checkedAt, null); assert.equal(after.status, 0); assert.equal(after.checkError, "");
    assert.equal(repo.getPublicVault().sites[0].name, "Updated");
    assert.deepEqual(admin.getAdminSite(1, id).site.tags, ["开发工具"]);
    assert.equal(repo.revealCredential(credentialId, session.key, ownerId, "password").password, "SavedSecret2026");
    assert.equal(repo.revealSiteTotp(id, session.key, ownerId).code.length, 6);
    for (let index = 0; index < 5; index++) repo.saveSite(siteInput.parse({ ...input, name: `Pin ${index}`, pinned: true, credentialId: null }), session.key, ownerId);
    assert.throws(() => admin.updateAdminSite(1, id, { ...updated, pinned: true }), isError(409));
    const ready = { ...updated, links: after.links };
    db().update(sites).set({ status: 1, checkedAt: 456 }).where(eq(sites.id, id)).run();
    assert.throws(() => admin.updateAdminSite(1, id, { ...ready, archived: true, categoryId: adminCategory }), isError(404));
    assert.equal(repo.requireSite(id, ownerId).archivedAt, null);
    admin.updateAdminSite(1, id, { ...ready, archived: true, pinned: true, description: "Archived note" });
    const archived = repo.requireSite(id, ownerId);
    assert.ok(archived.archivedAt !== null);
    assert.equal(archived.checkedAt, 456);
    assert.equal(archived.isPublic, false);
    assert.equal(archived.pinned, false);
    assert.equal(archived.description, "Archived note");
    assert.deepEqual(repo.getPublicVault().sites, []);
    assert.throws(() => admin.updateAdminSite(1, id, ready), isError(409));
    admin.updateAdminSite(1, id, { ...ready, isPublic: false, archived: true });
    assert.equal(repo.requireSite(id, ownerId).archivedAt, archived.archivedAt);
    admin.updateAdminSite(1, id, { ...ready, archived: false, pinned: true });
    const restored = repo.requireSite(id, ownerId);
    assert.equal(restored.archivedAt, null);
    assert.equal(restored.status, 0);
    assert.equal(restored.checkedAt, null);
    assert.equal(restored.isPublic, false);
    assert.equal(restored.pinned, false);
    assert.deepEqual(repo.getPublicVault().sites, []);
    for (const field of ["categoryId", "userId", "credentialId", "totpSecret", "totpRef", "clickCount", "lastClickedAt"] as const) assert.equal(restored[field], after[field], field);
    admin.deleteAdminSite(1, id);
    assert.equal(db().select().from(sites).where(eq(sites.id, id)).get(), undefined);
    assert.deepEqual(db().select().from(siteClicks).where(eq(siteClicks.siteId, id)).all(), []);
    assert.ok(db().select().from(credentials).where(eq(credentials.id, credentialId)).get());
    assert.throws(() => admin.getAdminSite(1, id), isError(404));
    assert.throws(() => admin.updateAdminSite(1, id, input), isError(404));
    assert.throws(() => admin.deleteAdminSite(1, id), isError(404));
    assert.deepEqual(db().$client.prepare("PRAGMA foreign_key_check").all(), []);
  } finally { auth.lockSession(root); auth.lockSession(member); db().$client.close(); }
});

test("admin site API enforces authentication, validates metadata and updates other owners' sites", { timeout: 30000 }, async () => {
  const socket = createServer(); await new Promise<void>((done) => socket.listen(0, "127.0.0.1", done));
  const port = (socket.address() as { port: number }).port; await new Promise<void>((done) => socket.close(() => done()));
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["scripts/start.mjs"], { cwd: resolve(__dirname, "../.."), env: { ...process.env, PORT: String(port), BIND_HOST: "127.0.0.1", DATABASE_PATH: join(mkdtempSync(join(tmpdir(), "mist-admin-sites-api-")), "vault.db"), COOKIE_SECURE: "false" }, stdio: "pipe" });
  let output = ""; child.stderr?.on("data", (chunk) => { output += String(chunk); });
  const request = (path: string, method = "GET", data?: unknown, cookie = "") => fetch(`${base}/api/${path}`, { method, headers: { "Content-Type": "application/json", Origin: base, Cookie: cookie }, ...(data !== undefined ? { body: JSON.stringify(data) } : {}) });
  try {
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw new Error(`Test server exited: ${output}`);
      try { if ((await request("session")).ok) break; } catch { /* server booting */ }
      await new Promise((done) => setTimeout(done, 100));
    }
    const profile = { password: "TestPassword2026", spaceName: "Space", spaceIcon: "mist", spaceDescription: "" };
    const setup = await request("auth/setup", "POST", { ...profile, username: "root" }); assert.equal(setup.status, 200);
    const root = setup.headers.get("set-cookie")!.split(";")[0];
    const settings = await (await request("site-settings")).json();
    assert.equal((await request("site-settings", "PUT", { ...settings, registrationOpen: true }, root)).status, 200);
    const registration = await request("auth/register", "POST", { ...profile, username: "member" }); assert.equal(registration.status, 200);
    const member = registration.headers.get("set-cookie")!.split(";")[0];
    const created = await request("sites", "POST", { ...input, credentialId: null }, member); assert.equal(created.status, 201);
    const { id } = await created.json(); const path = `admin/sites/${id}`;
    for (const cookie of ["", member]) for (const [method, data] of [["GET", undefined], ["PUT", { ...input, archived: true }], ["DELETE", undefined]] as const) assert.equal((await request(path, method, data, cookie)).status, cookie ? 403 : 401);
    const detail = await request(path, "GET", undefined, root); assert.equal(detail.status, 200);
    assert.match(detail.headers.get("cache-control")!, /no-store/);
    assert.equal((await detail.json()).site.ownerUsername, "member");
    assert.equal((await request(path, "PUT", { ...input, credentialId: null }, root)).status, 400);
    assert.equal((await request("admin/sites/no-id", "DELETE", undefined, root)).status, 404);
    assert.equal((await request(path, "PUT", { ...input, name: "Managed", isPublic: true }, root)).status, 200);
    const vault = await (await request("vault", "GET", undefined, member)).json();
    assert.equal(vault.sites[0].name, "Managed"); assert.equal(vault.sites[0].isPublic, true);
    assert.equal((await request(path, "PUT", { ...input, archived: "true" }, root)).status, 400);
    assert.equal((await request(path, "PUT", { ...input, name: "Managed", archived: true }, root)).status, 200);
    const archived = (await (await request(path, "GET", undefined, root)).json()).site;
    assert.ok(Number.isSafeInteger(archived.archivedAt));
    assert.equal(archived.isPublic, false);
    assert.equal((await (await request("vault", "GET", undefined, member)).json()).sites[0].archivedAt, archived.archivedAt);
    assert.deepEqual((await (await request("public/sites")).json()).sites, []);
    assert.equal((await request(path, "PUT", { ...input, name: "Managed", archived: false, isPublic: true, pinned: true }, root)).status, 200);
    const restored = (await (await request(path, "GET", undefined, root)).json()).site;
    assert.deepEqual([restored.archivedAt, restored.checkedAt, restored.isPublic, restored.pinned], [null, null, false, false]);
    assert.equal((await request(path, "DELETE", undefined, root)).status, 200);
    assert.deepEqual((await (await request("vault", "GET", undefined, member)).json()).sites, []);
    const list = await (await request("admin/sites?page=999", "GET", undefined, root)).json();
    assert.equal(list.page, 1); assert.equal(list.total, 0);
    assert.equal((await request(path, "DELETE", undefined, root)).status, 404);
  } finally { if (child.exitCode === null) { const finished = new Promise<void>((done) => child.once("exit", () => done())); child.kill(); await finished; } }
});
