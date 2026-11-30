import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:net";

test("pin API enforces the cap under concurrent requests and rejects other owners", { timeout: 30000 }, async () => {
  const socket = createServer(); await new Promise<void>((done) => socket.listen(0, "127.0.0.1", done));
  const port = (socket.address() as { port: number }).port; await new Promise<void>((done) => socket.close(() => done()));
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["scripts/start.mjs"], { cwd: resolve(__dirname, "../.."), env: { ...process.env, PORT: String(port), BIND_HOST: "127.0.0.1", DATABASE_PATH: join(mkdtempSync(join(tmpdir(), "mist-pin-api-")), "vault.db"), COOKIE_SECURE: "false" }, stdio: "pipe" });
  let output = ""; child.stderr?.on("data", (chunk) => { output += String(chunk); });
  let cookie = "";
  const request = (path: string, method = "GET", data?: unknown) => fetch(`${base}/api/${path}`, { method, headers: { "Content-Type": "application/json", Origin: base, Cookie: cookie }, ...(data !== undefined ? { body: JSON.stringify(data) } : {}) });
  try {
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw new Error(`Pin test server exited: ${output}`);
      try { if ((await request("session")).ok) break; } catch { /* server booting */ }
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.equal((await request("sites/1/pin", "PUT", { pinned: true })).status, 401);
    const account = { username: "pinadmin", password: "test-pins-api-password-2026", spaceName: "Pins", spaceIcon: "mist", spaceDescription: "" };
    const setup = await request("auth/setup", "POST", account); assert.equal(setup.status, 200);
    cookie = setup.headers.get("set-cookie")!.split(";")[0];
    const input = { name: "Example", description: "", categoryId: null, credentialId: null, links: ["https://example.com"], pinned: false };
    const ids: number[] = [];
    for (let i = 0; i < 8; i++) {
      const response = await request("sites", "POST", input); assert.equal(response.status, 201); ids.push((await response.json()).id);
    }
    assert.equal((await request(`sites/${ids[0]}/pin`, "PUT", { pinned: "true" })).status, 400);
    const responses = await Promise.all(ids.map((id) => request(`sites/${id}/pin`, "PUT", { pinned: true })));
    assert.equal(responses.filter((row) => row.status === 200).length, 5);
    assert.equal(responses.filter((row) => row.status === 409).length, 3);
    const vault = await (await request("vault")).json();
    const pinned = vault.sites.filter((site: { pinned: boolean }) => site.pinned);
    const unpinned = vault.sites.find((site: { pinned: boolean }) => !site.pinned);
    assert.equal(pinned.length, 5);
    assert.equal((await request("sites", "POST", { ...input, pinned: true })).status, 409);
    assert.equal((await request(`sites/${unpinned.id}`, "PUT", { ...input, pinned: true })).status, 409);
    assert.equal((await request(`sites/${pinned[0].id}/pin`, "PUT", { pinned: true })).status, 200);
    assert.equal((await request(`sites/${pinned[0].id}/pin`, "PUT", { pinned: false })).status, 200);
    assert.equal((await request(`sites/${unpinned.id}/pin`, "PUT", { pinned: true })).status, 200);
    const settings = await (await request("site-settings")).json();
    assert.equal((await request("site-settings", "PUT", { ...settings, registrationOpen: true })).status, 200);
    const signup = await request("auth/register", "POST", { ...account, username: "pinother" }); assert.equal(signup.status, 200);
    cookie = signup.headers.get("set-cookie")!.split(";")[0];
    assert.equal((await request(`sites/${ids[0]}/pin`, "PUT", { pinned: false })).status, 404);
    assert.equal((await request("sites", "POST", { ...input, pinned: true })).status, 201);
    assert.equal((await (await request("vault")).json()).sites.filter((site: { pinned: boolean }) => site.pinned).length, 1);
  } finally {
    if (child.exitCode === null) {
      const finished = new Promise<void>((done) => child.once("exit", () => done())); child.kill(); await finished;
    }
  }
});
