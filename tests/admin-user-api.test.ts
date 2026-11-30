import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { verifyTotp } from "../src/server/crypto";

test("admin user API protects root, disables access, and resets encrypted vaults after a server restart without the old password", { timeout: 90000 }, async () => {
  const filename = join(mkdtempSync(join(tmpdir(), "mist-admin-user-api-")), "vault.db");
  const listener = createServer(); await new Promise<void>((done) => listener.listen(0, "127.0.0.1", done));
  const port = (listener.address() as { port: number }).port; await new Promise<void>((done) => listener.close(() => done()));
  const base = `http://127.0.0.1:${port}`;
  let child: ChildProcess | undefined; let cookie = "";
  async function request(path: string, method = "GET", data?: unknown, authenticated = true, origin = base) {
    return fetch(`${base}/api/${path}`, { method, headers: { "Content-Type": "application/json", Origin: origin, ...(authenticated && cookie ? { Cookie: cookie } : {}) }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
  }
  async function start() {
    child = spawn(process.execPath, ["scripts/start.mjs"], { cwd: resolve(__dirname, "../.."), env: { ...process.env, PORT: String(port), BIND_HOST: "127.0.0.1", DATABASE_PATH: filename, COOKIE_SECURE: "false", NEXT_TELEMETRY_DISABLED: "1" }, stdio: "pipe" });
    let output = ""; child.stderr?.on("data", (chunk) => { output += String(chunk); });
    for (let attempt = 0; attempt < 150; attempt++) {
      if (child.exitCode !== null) throw new Error(`Test server exited: ${output}`);
      try { if ((await request("session", "GET", undefined, false)).ok) return; } catch { /* Wait for the server to listen. */ }
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`Test server did not start: ${output}`);
  }
  async function stop() {
    if (child && child.exitCode === null) {
      const exited = new Promise<void>((done) => child!.once("exit", () => done())); child.kill(); await exited;
    }
  }
  const profile = { spaceName: "Space", spaceIcon: "mist", spaceDescription: "" };
  const oldPassword = "OriginalPassword2026"; const newPassword = "ResetPassword2026";
  const edited = { username: "member_updated", email: "updated@example.com", spaceName: "Updated space" };
  const login = (username: string, password: string) => request("auth/login", "POST", { username, password }, false);
  const sessionCookie = (response: Response) => response.headers.get("set-cookie")!.split(";")[0];
  try {
    await start();
    for (const path of ["admin/users/2", "admin/users/2/status", "admin/users/2/storage-quota", "profile/password"]) assert.equal((await request(path, "PUT", {}, false)).status, 401);
    const setup = await request("auth/setup", "POST", { ...profile, username: "root", password: oldPassword }, false); assert.equal(setup.status, 200);
    cookie = sessionCookie(setup); let rootCookie = cookie;
    const settings = await (await request("site-settings")).json();
    assert.equal((await request("site-settings", "PUT", { ...settings, registrationOpen: true })).status, 200);
    const registration = await request("auth/register", "POST", { ...profile, username: "member", password: oldPassword }, false); assert.equal(registration.status, 200);
    cookie = sessionCookie(registration); const memberCookie = cookie;
    const memberId = (await (await request("session")).json()).user.id; assert.equal(memberId, 2);
    assert.equal((await request(`admin/users/${memberId}`, "PUT", edited)).status, 403);
    assert.equal((await request(`admin/users/${memberId}/status`, "PUT", { status: 0 })).status, 403);
    const quotaPath = `admin/users/${memberId}/storage-quota`;
    assert.equal((await request(quotaPath, "PUT", { storageQuotaMb: 500 })).status, 403);
    const savedCredential = await (await request("credentials", "POST", { title: "Saved credential", username: "site-user", password: "PreservedSiteSecret" })).json();
    const siteSecret = "JBSWY3DPEHPK3PXP";
    const savedSite = await (await request("sites", "POST", { name: "Saved site", categoryId: null, credentialId: savedCredential.id, links: ["https://example.com"], totpSecret: siteSecret })).json();
    const backupBefore = await (await request("export")).json();
    cookie = rootCookie;
    for (const id of ["1", "01"]) {
      assert.equal((await request(`admin/users/${id}`, "PUT", { ...edited, password: newPassword })).status, 403);
      for (const status of [0, 1]) assert.equal((await request(`admin/users/${id}/status`, "PUT", { status })).status, 403);
    }
    assert.equal((await request("admin/users/99999", "PUT", edited)).status, 404);
    assert.equal((await request("admin/users/2/status", "PUT", { status: "0" })).status, 400);
    assert.equal((await request("admin/users/2", "PUT", { ...edited, role: "admin" })).status, 400);
    assert.equal((await request("admin/users/2", "PUT", { ...edited, currentPassword: oldPassword })).status, 400);
    assert.equal((await request("admin/users/2/status", "PUT", { status: 0 }, true, "https://evil.example")).status, 403);
    assert.equal((await request("mail-settings", "PUT", { enabled: true, host: "smtp.example.com", port: 465, security: "tls", username: "", from: "sender@example.com" })).status, 200);
    const edit = await request("admin/users/2", "PUT", edited); assert.equal(edit.status, 200); assert.equal((await edit.json()).email, edited.email);
    assert.equal((await request("mail-settings", "PUT", { enabled: false, host: "", port: 465, security: "tls", username: "", from: "" })).status, 200);
    const list = await (await request("admin/users")).json();
    const memberRow = (rows: typeof list) => rows.items.find((user: { id: number }) => user.id === memberId);
    assert.equal(memberRow(list).status, 1);
    assert.equal(memberRow(list).storageQuotaMb, 200); assert.equal(memberRow(list).storageUsedBytes, 0);
    for (const storageQuotaMb of [-1, 1.5, "300", 1048577]) {
      assert.equal((await request(quotaPath, "PUT", { storageQuotaMb })).status, 400);
    }
    assert.equal((await request(quotaPath, "PUT", { storageQuotaMb: 350 }, true, "https://evil.example")).status, 403);
    assert.equal((await request("admin/users/99999/storage-quota", "PUT", { storageQuotaMb: 350 })).status, 404);
    assert.deepEqual(await (await request(quotaPath, "PUT", { storageQuotaMb: 350 })).json(), { id: memberId, storageQuotaMb: 350 });
    assert.deepEqual(await (await request("admin/users/1/storage-quota", "PUT", { storageQuotaMb: 300 })).json(), { id: 1, storageQuotaMb: 300 });
    assert.ok(!JSON.stringify(list).includes("passwordResetKey")); assert.ok(!JSON.stringify(backupBefore).includes("passwordResetKey"));
    assert.equal((await request("admin/users/2/status", "PUT", { status: 0 })).status, 200);
    cookie = memberCookie;
    assert.equal((await request("vault")).status, 401); assert.equal((await (await request("session")).json()).authenticated, false);
    assert.equal((await login(edited.username, oldPassword)).status, 403);
    cookie = rootCookie; assert.equal((await request("admin/users/2/status", "PUT", { status: 1 })).status, 200);
    cookie = memberCookie; assert.equal((await request("vault")).status, 401);

    // All process memory, including user sessions, is discarded here.
    await stop(); await start();
    const rootLogin = await login("root", oldPassword); assert.equal(rootLogin.status, 200); cookie = rootCookie = sessionCookie(rootLogin);
    assert.equal(memberRow(await (await request("admin/users")).json()).storageQuotaMb, 350);
    const reset = await request("admin/users/2", "PUT", { ...edited, password: newPassword }); assert.equal(reset.status, 200);
    assert.equal((await login(edited.username, oldPassword)).status, 401);
    const memberLogin = await login(edited.username, newPassword); assert.equal(memberLogin.status, 200); cookie = sessionCookie(memberLogin);
    assert.equal((await (await request(`credentials/${savedCredential.id}/reveal`, "POST", { kind: "password" })).json()).password, "PreservedSiteSecret");
    const code = await (await request(`sites/${savedSite.id}/totp`, "POST")).json(); assert.notEqual(verifyTotp(siteSecret, code.code), null);
    const backupAfter = await (await request("export")).json();
    assert.notEqual(backupBefore.credentials[0].encrypted, backupAfter.credentials[0].encrypted);
    assert.notEqual(backupBefore.sites[0].totpSecret, backupAfter.sites[0].totpSecret);
    assert.notEqual(backupBefore.salt, backupAfter.salt);
    cookie = rootCookie;
    assert.equal((await request("profile/account", "PUT", { username: "root_updated", email: "root@example.com" })).status, 200);
    assert.equal((await request("profile/password", "PUT", { currentPassword: oldPassword, password: newPassword })).status, 200);
    assert.equal((await (await request("session")).json()).user.id, 1);
    assert.equal((await request("admin/users/1", "PUT", edited)).status, 403);
    assert.equal((await login("root_updated", oldPassword)).status, 401);
    assert.equal((await login("root_updated", newPassword)).status, 200);
  } finally { await stop(); }
});
