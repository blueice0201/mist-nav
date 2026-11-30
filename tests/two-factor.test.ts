import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import Database from "better-sqlite3";
import { decrypt, deriveKeys, generateTotp, recoveryCodeHash } from "../src/server/crypto";

test("production two-factor API requires both factors, consumes codes once, revokes sessions and survives restore", { timeout: 90000 }, async () => {
  const project = resolve(__dirname, "../.."); const directory = mkdtempSync(join(tmpdir(), "mist-2fa-api-"));
  let filename = join(directory, "vault.db"); let child: ChildProcess | undefined; let cookie = "";
  const socket = createServer(); await new Promise<void>((res) => socket.listen(0, "127.0.0.1", res));
  const port = (socket.address() as { port: number }).port; await new Promise<void>((res) => socket.close(() => res()));
  const base = `http://127.0.0.1:${port}`; const password = "account-test-password-2026";
  async function request(path: string, method = "POST", data?: unknown, token = cookie) {
    return fetch(`${base}/api/${path}`, { method, headers: { "Content-Type": "application/json", Origin: base, ...(token ? { Cookie: token } : {}) }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
  }
  async function start() {
    child = spawn(process.execPath, ["scripts/start.mjs"], { cwd: project, env: { ...process.env, PORT: String(port), BIND_HOST: "127.0.0.1", DATABASE_PATH: filename, COOKIE_SECURE: "false" }, stdio: "pipe" });
    let output = ""; child.stderr?.on("data", (chunk) => { output += String(chunk); });
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw new Error(output);
      try { if ((await request("session", "GET")).ok) return; } catch { /* waiting for server */ }
      await new Promise((res) => setTimeout(res, 100));
    }
    throw new Error(`Test server did not start: ${output}`);
  }
  async function stop() {
    if (child && child.exitCode === null) { const exited = new Promise<void>((res) => child!.once("exit", () => res())); child.kill(); await exited; }
  }
  const login = (code?: string) => request("auth/login", "POST", { username: "owner", password, ...(code ? { code } : {}) }, "");
  const cookieOf = (response: Response) => response.headers.get("set-cookie")!.split(";")[0];
  try {
    await start();
    assert.equal((await request("two-factor/setup", "POST", { password })).status, 401);
    const created = await request("auth/setup", "POST", { username: "owner", password, spaceName: "Test space", spaceIcon: "mist", spaceDescription: "Temporary test account" });
    assert.equal(created.status, 200); cookie = cookieOf(created);
    const secondSession = cookieOf(await login());
    assert.equal((await request("two-factor/setup", "POST", { password: "incorrect-password" })).status, 400);
    assert.equal((await request("two-factor/confirm", "POST", { code: "123456" })).status, 400);
    assert.equal((await request("two-factor/setup", "POST", { password })).status, 200);
    assert.equal((await request("two-factor/setup", "DELETE")).status, 200);
    assert.equal((await request("two-factor/confirm", "POST", { code: "123456" })).status, 400);
    const enrollmentResponse = await request("two-factor/setup", "POST", { password });
    assert.match(enrollmentResponse.headers.get("cache-control")!, /no-store/);
    const enrollment = await enrollmentResponse.json(); assert.match(enrollment.secret, /^[A-Z2-7]{32}$/);
    assert.match(enrollment.qrCode, /^data:image\/png;base64,/); assert.equal(new URL(enrollment.uri).searchParams.get("secret"), enrollment.secret);
    const nearbyCodes = new Set([-2, -1, 0, 1, 2].map((offset) => generateTotp(enrollment.secret, Date.now() + offset * 30000).code));
    let invalidCode = "000000"; while (nearbyCodes.has(invalidCode)) invalidCode = (Number(invalidCode) + 1).toString().padStart(6, "0");
    const usedCode = generateTotp(enrollment.secret).code;
    const confirmed = await request("two-factor/confirm", "POST", { code: usedCode }); assert.equal(confirmed.status, 200);
    const { user, recoveryCodes } = await confirmed.json(); assert.equal(user.twoFactorEnabled, true); assert.equal(recoveryCodes.length, 10);
    assert.equal((await request("vault", "GET", undefined, secondSession)).status, 401);
    assert.equal((await request("two-factor/setup", "POST", { password })).status, 409);
    const status = await (await request("session", "GET")).json();
    assert.equal(status.user.twoFactorEnabled, true); assert.ok(!JSON.stringify(status).includes(enrollment.secret)); assert.equal(status.user.totpSecret, undefined);
    assert.equal((await request("profile", "PUT", { ...status.user, twoFactorEnabled: false, totpSecret: null, recoveryCodes: [] })).status, 200);
    assert.equal((await (await request("session", "GET")).json()).user.twoFactorEnabled, true);
    const sqlite = new Database(filename, { readonly: true });
    const stored = sqlite.prepare("SELECT * FROM users").get() as { id: number; auth_ref: string; salt: string; totp_secret: string; recovery_codes: string };
    sqlite.close(); assert.match(stored.totp_secret, /^v1\./); assert.notEqual(stored.totp_secret, enrollment.secret);
    const { key } = await deriveKeys(password, stored.salt);
    assert.equal(decrypt(stored.totp_secret, key, `account:totp:${stored.auth_ref}`), enrollment.secret);
    assert.throws(() => decrypt(stored.totp_secret, key, "account:totp:another-user")); key.fill(0);
    assert.deepEqual(JSON.parse(stored.recovery_codes), recoveryCodes.map((code: string) => recoveryCodeHash(stored.auth_ref, code)));
    const challenge = await login(); assert.equal(challenge.status, 400); assert.equal((await challenge.json()).code, "TWO_FACTOR_REQUIRED"); assert.equal(challenge.headers.get("set-cookie"), null);
    const badCode = await login(invalidCode); assert.equal(badCode.status, 401); assert.equal(badCode.headers.get("set-cookie"), null);
    assert.equal((await login(usedCode)).status, 401);
    const newTotp = generateTotp(enrollment.secret, Date.now() + 30000).code;
    const totpLogin = await login(newTotp); assert.equal(totpLogin.status, 200); const totpCookie = cookieOf(totpLogin);
    const replay = await Promise.all([login(newTotp), login(newTotp)]); replay.forEach((response) => assert.equal(response.status, 401));
    const recovered = await login(recoveryCodes[0]); assert.equal(recovered.status, 200);
    assert.equal((await login(recoveryCodes[0])).status, 401);
    assert.equal((await request("two-factor/disable", "POST", { password: "wrong-password", code: recoveryCodes[1] })).status, 400);
    assert.equal((await request("two-factor/disable", "POST", { password, code: invalidCode })).status, 400);
    const regenerated = await request("two-factor/recovery", "POST", { password, code: recoveryCodes[1] }); assert.equal(regenerated.status, 200);
    const replacement = (await regenerated.json()).recoveryCodes;
    assert.equal((await request("vault", "GET", undefined, totpCookie)).status, 401);
    assert.equal((await login(recoveryCodes[2])).status, 401);
    const backup = await (await request("export", "GET")).json(); assert.equal(backup.version, 5);
    assert.equal(backup.twoFactor.encryptedSecret, stored.totp_secret); assert.ok(!JSON.stringify(backup).includes(enrollment.secret));
    replacement.forEach((code: string) => assert.ok(!JSON.stringify(backup).includes(code)));
    await stop();
    const backupPath = join(directory, "backup.json"); filename = join(directory, "restored.db"); writeFileSync(backupPath, JSON.stringify(backup));
    const restored = spawnSync(process.execPath, ["scripts/restore.mjs", backupPath, filename], { cwd: project, encoding: "utf8" }); assert.equal(restored.status, 0, restored.stderr);
    cookie = ""; await start(); assert.equal((await login()).status, 400); assert.equal((await login(recoveryCodes[0])).status, 401);
    const restoredLogin = await login(replacement[0]); assert.equal(restoredLogin.status, 200); cookie = cookieOf(restoredLogin);
    const restoredStatus = await (await request("session", "GET")).json(); assert.equal(restoredStatus.user.id, user.id); assert.equal(restoredStatus.user.twoFactorEnabled, true);
    assert.equal((await login(replacement[0])).status, 401);
    assert.equal((await request("two-factor/disable", "POST", { password, code: replacement[1] })).status, 200);
    const cleared = new Database(filename, { readonly: true });
    assert.deepEqual(cleared.prepare("SELECT totp_secret, totp_last_step, recovery_codes FROM users").get(), { totp_secret: null, totp_last_step: -1, recovery_codes: "[]" }); cleared.close();
    assert.equal((await login()).status, 200);
    // v2 backups remain restorable without a second factor.
    const v2Path = join(directory, "v2.json"); const v2Db = join(directory, "v2.db");
    writeFileSync(v2Path, JSON.stringify({ ...backup, version: 2, twoFactor: undefined }));
    const v2Restore = spawnSync(process.execPath, ["scripts/restore.mjs", v2Path, v2Db], { cwd: project, encoding: "utf8" }); assert.equal(v2Restore.status, 0, v2Restore.stderr);
    const old = new Database(v2Db); assert.equal((old.prepare("SELECT totp_secret FROM users").get() as { totp_secret: null }).totp_secret, null); old.close();
  } finally { await stop(); }
});

test("binding expiration, per-user isolation, account lock and async session revocation", async () => {
  process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "mist-2fa-state-")), "vault.db");
  const auth = await import("../src/server/auth"); const { saveSiteSettings, getSiteSettings } = await import("../src/server/site-settings");
  const account = { username: "owner", password: "test-password-2026", spaceName: "Test", spaceIcon: "mist", spaceDescription: "Test space" };
  const token = await auth.register(account, true); const session = auth.sessionFor(token)!;
  const pending = await auth.startTwoFactor(session, account.password); session.pendingTwoFactor!.expiresAt = Date.now() - 1;
  assert.throws(() => auth.enableTwoFactor(session, generateTotp(pending.secret).code), /过期/); assert.equal(auth.getUser(session.userId)!.totpSecret, null);
  const setup = await auth.startTwoFactor(session, account.password); const result = auth.enableTwoFactor(session, generateTotp(setup.secret).code);
  saveSiteSettings({ ...getSiteSettings(), registrationOpen: true });
  const otherToken = await auth.register({ ...account, username: "another" }); const other = auth.sessionFor(otherToken)!;
  assert.equal(auth.getUser(other.userId)!.totpSecret, null);
  const anotherLogin = await auth.login("another", account.password); assert.ok(auth.sessionFor(anotherLogin)); auth.lockSession(anotherLogin);
  await assert.rejects(auth.manageTwoFactor(other, account.password, result.recoveryCodes[0], true), /尚未开启/);
  assert.equal(auth.getUser(session.userId)!.recoveryCodes.length, 10);
  for (let i = 0; i < 10; i++) await assert.rejects(auth.login("owner", account.password, "not-a-valid-code"));
  assert.ok(auth.getUser(session.userId)!.lockedUntil > Date.now());
  await assert.rejects(auth.manageTwoFactor(session, account.password, result.recoveryCodes[0], true), /次数过多/);
  const inFlight = auth.startTwoFactor(other, account.password); auth.lockSession(otherToken);
  await assert.rejects(inFlight, /重新登录/); assert.equal(other.pendingTwoFactor, undefined);
  assert.throws(() => auth.enableTwoFactor(other, "123456"), /重新登录/); auth.lockSession(token);
});
