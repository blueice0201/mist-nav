import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:net";

test("anonymous browsing includes public sites across owners without granting editing or secret access", { timeout: 30000 }, async () => {
  const socket = createServer(); await new Promise<void>((done) => socket.listen(0, "127.0.0.1", done));
  const port = (socket.address() as { port: number }).port; await new Promise<void>((done) => socket.close(() => done()));
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["scripts/start.mjs"], { cwd: resolve(__dirname, "../.."), env: { ...process.env, PORT: String(port), BIND_HOST: "127.0.0.1", DATABASE_PATH: join(mkdtempSync(join(tmpdir(), "mist-public-api-")), "vault.db"), COOKIE_SECURE: "false" }, stdio: "pipe" });
  let output = ""; child.stderr?.on("data", (chunk) => { output += String(chunk); });
  let cookie = "";
  const request = (path: string, method = "GET", data?: unknown, authenticated = true) => fetch(`${base}/api/${path}`, { method, headers: { "Content-Type": "application/json", Origin: base, ...(authenticated && cookie ? { Cookie: cookie } : {}) }, ...(data !== undefined ? { body: JSON.stringify(data) } : {}) });
  const publicSites = async () => {
    const response = await request("public/sites", "GET", undefined, false);
    assert.equal(response.status, 200); assert.match(response.headers.get("cache-control")!, /no-store/);
    return response.json();
  };
  try {
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw new Error(`Public test server exited: ${output}`);
      try { if ((await request("session")).ok) break; } catch { /* server booting */ }
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.deepEqual((await publicSites()).sites, []);
    const account = { username: "publicadmin", password: "public-api-password-2026", spaceName: "Space", spaceIcon: "mist", spaceDescription: "" };
    const setup = await request("auth/setup", "POST", account); assert.equal(setup.status, 200);
    cookie = setup.headers.get("set-cookie")!.split(";")[0];
    const input = { name: "Public example", description: "Shared", categoryId: null, credentialId: null, links: ["https://example.com"], pinned: false };
    const added = await request("sites", "POST", { ...input, isPublic: true, tags: [" 文档 ", "DevTools", "devtools"], newCredential: { title: "Hidden", username: "hidden@example.com", password: "hidden-password" }, totpSecret: "JBSWY3DPEHPK3PXP" });
    assert.equal(added.status, 201); const { id } = await added.json();
    assert.equal((await request("sites", "POST", { ...input, name: "Private example" })).status, 201);
    assert.equal((await request(`sites/${id}`, "PUT", { ...input, isPublic: "true" })).status, 400);
    const visible = await publicSites(); assert.deepEqual(visible.sites.map((site: { id: number }) => site.id), [id]);
    assert.deepEqual(visible.sites[0].tags, ["文档", "DevTools"]);
    for (const tags of [["1", "2", "3", "4", "5", "6"], [" "], ["a".repeat(21)], [1], "单个标签"]) {
      assert.equal((await request("sites", "POST", { ...input, tags })).status, 400);
      assert.equal((await request(`sites/${id}`, "PUT", { ...input, tags })).status, 400);
    }
    assert.ok(!JSON.stringify(visible).includes("hidden@example.com"));
    const vault = await (await request("vault")).json(); const credentialId = vault.sites.find((site: { id: number }) => site.id === id).credentialId;
    for (const [path, method, body] of [
      ["vault", "GET", undefined], ["export", "GET", undefined],
      [`sites/${id}`, "PUT", { ...input, isPublic: false }], [`sites/${id}`, "DELETE", undefined],
      [`sites/${id}/archive`, "PUT", { archived: true }], [`sites/${id}/totp`, "POST", {}], [`sites/${id}/pin`, "PUT", { pinned: true }],
      [`sites/${id}/clicks`, "GET", undefined], [`sites/${id}/clicks`, "POST", { url: input.links[0] }],
      [`credentials/${credentialId}/reveal`, "POST", { kind: "password" }], ["sites", "POST", input],
    ] as const) assert.equal((await request(path, method, body, false)).status, 401, path);
    const settings = await (await request("site-settings")).json();
    assert.equal((await request("site-settings", "PUT", { ...settings, registrationOpen: true })).status, 200);
    const signup = await request("auth/register", "POST", { ...account, username: "publicother" }); assert.equal(signup.status, 200);
    cookie = signup.headers.get("set-cookie")!.split(";")[0];
    assert.equal((await request(`sites/${id}`, "PUT", { ...input, isPublic: false })).status, 404);
    assert.equal((await request(`sites/${id}/archive`, "PUT", { archived: true })).status, 404);
    assert.deepEqual((await (await request("vault")).json()).sites, []);
    assert.equal((await request("sites", "POST", { ...input, name: "Other public", isPublic: true })).status, 201);
    assert.equal((await publicSites()).sites.length, 2);
    const login = await request("auth/login", "POST", { username: account.username, password: account.password });
    assert.equal(login.status, 200); cookie = login.headers.get("set-cookie")!.split(";")[0];
    assert.equal((await request(`sites/${id}`, "PUT", { ...input, credentialId, isPublic: false })).status, 200);
    assert.deepEqual((await publicSites()).sites.map((site: { name: string }) => site.name), ["Other public"]);
    assert.equal((await request(`sites/${id}`, "PUT", { ...input, credentialId, isPublic: true })).status, 200);
    assert.deepEqual((await publicSites()).sites.find((site: { id: number }) => site.id === id).tags, ["文档", "DevTools"]);
    assert.equal((await request(`sites/${id}`, "PUT", { ...input, credentialId, tags: [] })).status, 200);
    assert.deepEqual((await publicSites()).sites.find((site: { id: number }) => site.id === id).tags, []);
    assert.equal((await request(`sites/${id}/archive`, "PUT", { archived: "true" })).status, 400);
    const archive = await request(`sites/${id}/archive`, "PUT", { archived: true });
    assert.equal(archive.status, 200);
    const archivedAt = (await archive.json()).archivedAt;
    assert.ok(Number.isSafeInteger(archivedAt));
    assert.equal((await publicSites()).sites.length, 1);
    assert.equal((await request(`sites/${id}/pin`, "PUT", { pinned: true })).status, 409);
    assert.equal((await request(`sites/${id}`, "PUT", { ...input, credentialId, isPublic: true })).status, 409);
    assert.equal((await request(`sites/${id}`, "PUT", { ...input, credentialId, description: "Archived note" })).status, 200);
    const archivedSite = (await (await request("vault")).json()).sites.find((site: { id: number }) => site.id === id);
    assert.equal(archivedSite.archivedAt, archivedAt);
    assert.equal(archivedSite.description, "Archived note");
    assert.equal(archivedSite.credentialId, credentialId);
    assert.equal((await request(`sites/${id}/clicks`, "POST", { url: input.links[0] })).status, 200);
    const restore = await request(`sites/${id}/archive`, "PUT", { archived: false });
    assert.equal(restore.status, 200);
    assert.equal((await restore.json()).archivedAt, null);
    assert.equal((await publicSites()).sites.length, 1);
    assert.equal((await request(`sites/${id}`, "PUT", { ...input, credentialId, isPublic: true })).status, 200);
    assert.equal((await request("auth/lock", "POST")).status, 200);
    assert.equal((await request("vault")).status, 401);
    assert.equal((await publicSites()).sites.length, 2);
  } finally {
    if (child.exitCode === null) {
      const finished = new Promise<void>((done) => child.once("exit", () => done())); child.kill(); await finished;
    }
  }
});
