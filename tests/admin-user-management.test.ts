import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { adminUserInput, adminUserStatusInput } from "../src/lib/admin";
import { changePasswordInput } from "../src/lib/account";
import { siteInput } from "../src/lib/validation";
import { decrypt, generateTotp } from "../src/server/crypto";

test("admin edit and status inputs reject privilege changes and invalid passwords", () => {
  const value = { username: " Member ", email: " user@example.com ", spaceName: " Space ", password: "" };
  assert.deepEqual(adminUserInput.parse(value), { username: "member", email: "user@example.com", spaceName: "Space", password: "" });
  for (const clearTwoFactor of [true, false]) assert.equal(adminUserInput.parse({ ...value, clearTwoFactor }).clearTwoFactor, clearTwoFactor);
  for (const extra of [{ role: "admin" }, { status: 0 }, { id: 1 }, { certificateAccess: "enabled" }, { emailCode: "123456" }, { currentPassword: "OriginalPassword2026" }, { totpSecret: null }, { recoveryCodes: [] }, { clearTwoFactor: "true" }, { clearTwoFactor: null }]) {
    assert.equal(adminUserInput.safeParse({ ...value, ...extra }).success, false);
  }
  for (const patch of [{ username: "ab" }, { email: "bad-email" }, { spaceName: " " }, { password: "short" }, { password: "letters-only" }]) {
    assert.equal(adminUserInput.safeParse({ ...value, ...patch }).success, false);
  }
  for (const status of [true, "1", 2, -1, null]) assert.equal(adminUserStatusInput.safeParse({ status }).success, false);
  assert.equal(changePasswordInput.safeParse({ currentPassword: "", password: "NewPassword2026" }).success, false);
});

test("admin management protects user 1, disables sessions, and preserves ciphertexts when changing passwords", async () => {
  process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "mist-user-management-")), "vault.db");
  const { db } = await import("../src/server/db");
  const { users, credentials } = await import("../src/server/schema");
  const auth = await import("../src/server/auth");
  const admin = await import("../src/server/admin");
  const { getSiteSettings, saveSiteSettings } = await import("../src/server/site-settings");
  const { saveMailSettings } = await import("../src/server/mail-settings");
  const { saveCredential, revealCredential, saveSite, revealSiteTotp } = await import("../src/server/repository");
  const { unwrapPasswordKey } = await import("../src/server/password-reset-key");
  const password = "AccountPassword2026"; const nextPassword = "ChangedPassword2026";
  const tokens: string[] = [];
  const profile = { spaceName: "Space", spaceIcon: "mist", spaceDescription: "" };
  const payload = { username: "member", email: "member@example.com", spaceName: "Updated space" };
  const isError = (status: number) => (error: unknown) => error instanceof auth.AppError && error.status === status;
  const rootToken = await auth.register({ ...profile, username: "root", password }, true); tokens.push(rootToken);
  const rootSession = auth.sessionFor(rootToken)!;
  try {
    saveSiteSettings({ ...getSiteSettings(), registrationOpen: true });
    const memberToken = await auth.register({ ...profile, username: "member", password }); tokens.push(memberToken);
    const memberSession = auth.sessionFor(memberToken)!; const memberId = memberSession.userId;
    assert.equal(memberId, 2); assert.equal(auth.getUser(memberId)!.status, 1);
    assert.match(auth.getUser(memberId)!.passwordResetKey, /^v1\./);
    assert.ok(!auth.getUser(memberId)!.passwordResetKey.includes(memberSession.key.toString("hex")));
    for (const status of [0, 1] as const) assert.throws(() => admin.setUserStatus(1, 1, status), isError(403));
    await assert.rejects(admin.updateAdminUser(1, 1, { ...payload, username: "root", clearTwoFactor: true }), isError(403));
    await assert.rejects(admin.updateAdminUser(memberId, memberId, payload), isError(403));
    assert.throws(() => admin.setUserStatus(memberId, memberId, 0), isError(403));
    await assert.rejects(admin.updateAdminUser(1, 9999, payload), isError(404));
    assert.throws(() => admin.setUserStatus(1, 9999, 0), isError(404));

    saveMailSettings({ enabled: true, host: "smtp.example.com", port: 465, security: "tls", username: "", from: "sender@example.com" });
    assert.throws(() => auth.updateAccountInfo(memberId, { username: "member", email: "self@example.com" }), /验证码/);
    const edited = await admin.updateAdminUser(1, memberId, adminUserInput.parse({ ...payload, username: " Renamed_Member " }));
    assert.equal(edited.username, "renamed_member"); assert.equal(edited.email, payload.email); assert.equal(edited.spaceName, payload.spaceName);
    assert.equal(auth.sessionFor(memberToken), memberSession);
    await assert.rejects(admin.updateAdminUser(1, memberId, { ...payload, username: "root" }), isError(409));
    assert.equal(auth.getUser(memberId)!.username, "renamed_member");
    saveMailSettings({ enabled: false, host: "", port: 465, security: "tls", username: "", from: "" });
    await admin.updateAdminUser(1, memberId, payload);

    const credentialId = saveCredential({ title: "Secret", username: "site-account", password: "SavedSitePassword" }, memberSession.key, memberId);
    const siteSecret = "JBSWY3DPEHPK3PXP";
    const siteId = saveSite(siteInput.parse({ name: "Private site", categoryId: null, credentialId, links: ["https://example.com"], totpSecret: siteSecret }), memberSession.key, memberId);
    const enrollment = await auth.startTwoFactor(memberSession, password);
    const recovery = auth.enableTwoFactor(memberSession, generateTotp(enrollment.secret).code).recoveryCodes;
    const original = auth.getUser(memberId)!;
    await assert.rejects(admin.updateAdminUser(memberId, memberId, { ...payload, clearTwoFactor: true }), isError(403));
    assert.equal((await admin.updateAdminUser(1, memberId, { ...payload, clearTwoFactor: false })).twoFactorEnabled, true);
    assert.deepEqual(auth.getUser(memberId), original);
    const secretBefore = db().select().from(credentials).where(eq(credentials.id, credentialId)).get()!.encrypted;
    await assert.rejects(admin.updateAdminUser(1, memberId, { ...payload, username: "root", password: nextPassword }), isError(409));
    assert.deepEqual(auth.getUser(memberId), original);
    assert.equal(db().select().from(credentials).where(eq(credentials.id, credentialId)).get()!.encrypted, secretBefore);

    await admin.updateAdminUser(1, memberId, { ...payload, password: nextPassword });
    assert.equal(auth.sessionFor(memberToken), null); assert.ok(memberSession.key.every((byte) => byte === 0));
    await assert.rejects(auth.login("member", password, recovery[0]), isError(401));
    const changedToken = await auth.login("member", nextPassword, recovery[0]); tokens.push(changedToken);
    const changedSession = auth.sessionFor(changedToken)!;
    assert.equal(revealCredential(credentialId, changedSession.key, memberId, "password").password, "SavedSitePassword");
    assert.equal(revealSiteTotp(siteId, changedSession.key, memberId).code, generateTotp(siteSecret).code);
    assert.equal(decrypt(auth.getUser(memberId)!.totpSecret!, changedSession.key, `account:totp:${original.authRef}`), enrollment.secret);
    const accountAfter = auth.getUser(memberId)!;
    const recovered = unwrapPasswordKey(accountAfter);
    assert.deepEqual(recovered, changedSession.key); recovered.fill(0);
    assert.throws(() => unwrapPasswordKey({ ...accountAfter, authRef: "another-account" }));
    assert.throws(() => unwrapPasswordKey({ ...accountAfter, salt: original.salt }));
    assert.notEqual(db().select().from(credentials).where(eq(credentials.id, credentialId)).get()!.encrypted, secretBefore);
    auth.lockSession(changedToken);

    // No live session remains: the encrypted recovery key survives reconnects.
    const resetCache = globalThis as typeof globalThis & { mistDbVersion?: number }; resetCache.mistDbVersion = 0;
    await admin.updateAdminUser(1, memberId, { ...payload, password });
    const offlineToken = await auth.login("member", password, recovery[1]); tokens.push(offlineToken);
    assert.equal(revealCredential(credentialId, auth.sessionFor(offlineToken)!.key, memberId, "password").password, "SavedSitePassword");
    const heldSession = auth.sessionFor(offlineToken)!;
    admin.setUserStatus(1, memberId, 0);
    assert.equal(auth.sessionFor(offlineToken), null); assert.ok(heldSession.key.every((byte) => byte === 0));
    await assert.rejects(auth.login("member", password, recovery[2]), isError(403));
    admin.setUserStatus(1, memberId, 1);
    assert.equal(auth.sessionFor(offlineToken), null);
    const enabledToken = await auth.login("member", password, recovery[2]); tokens.push(enabledToken);
    assert.equal(revealCredential(credentialId, auth.sessionFor(enabledToken)!.key, memberId, "password").password, "SavedSitePassword");
    // A status changed outside the management endpoint still invalidates an existing session.
    db().update(users).set({ status: 0 }).where(eq(users.id, memberId)).run();
    assert.equal(auth.sessionFor(enabledToken), null);
    db().update(users).set({ status: 1 }).where(eq(users.id, memberId)).run();

    // Legacy accounts have no recoverable key until one successful login.
    db().update(users).set({ passwordResetKey: "" }).where(eq(users.id, memberId)).run();
    const legacyBefore = auth.getUser(memberId)!;
    await assert.rejects(admin.updateAdminUser(1, memberId, { ...payload, password: nextPassword, email: "must-not-save@example.com" }), (error: unknown) => error instanceof auth.AppError && error.code === "PASSWORD_RESET_NOT_READY");
    assert.deepEqual(auth.getUser(memberId), legacyBefore);
    const legacyLogin = await auth.login("member", password, recovery[3]); tokens.push(legacyLogin);
    assert.match(auth.getUser(memberId)!.passwordResetKey, /^v1\./); auth.lockSession(legacyLogin);
    await admin.updateAdminUser(1, memberId, { ...payload, password: nextPassword });
    const migratedLogin = await auth.login("member", nextPassword, recovery[4]); tokens.push(migratedLogin);
    assert.equal(revealCredential(credentialId, auth.sessionFor(migratedLogin)!.key, memberId, "password").password, "SavedSitePassword");
    auth.lockSession(migratedLogin);

    const keyFile = join(process.env.DATABASE_PATH!, "..", "keys", ".password-reset-key");
    const masterBefore = readFileSync(keyFile);
    const noKeyBefore = auth.getUser(memberId)!;
    renameSync(keyFile, `${keyFile}.test-backup`);
    try {
      await assert.rejects(admin.updateAdminUser(1, memberId, { ...payload, password }), (error: unknown) => error instanceof auth.AppError && error.code === "PASSWORD_RESET_KEY_UNAVAILABLE");
      assert.deepEqual(auth.getUser(memberId), noKeyBefore);
    } finally { renameSync(`${keyFile}.test-backup`, keyFile); }
    assert.deepEqual(readFileSync(keyFile), masterBefore);

    // Corrupt ciphertext must roll back every row and the password verifier.
    const validCiphertext = db().select().from(credentials).where(eq(credentials.id, credentialId)).get()!.encrypted;
    db().update(credentials).set({ encrypted: "corrupt" }).where(eq(credentials.id, credentialId)).run();
    await assert.rejects(admin.updateAdminUser(1, memberId, { ...payload, password, clearTwoFactor: true }));
    assert.deepEqual(auth.getUser(memberId), noKeyBefore);
    db().update(credentials).set({ encrypted: validCiphertext }).where(eq(credentials.id, credentialId)).run();

    // Revoked administrator sessions must not commit a reset after async derivation.
    let authorizationChecks = 0;
    await assert.rejects(admin.updateAdminUser(1, memberId, { ...payload, password }, () => { if (++authorizationChecks === 2) throw new auth.AppError("空间已锁定", 401); }), isError(401));
    assert.equal(authorizationChecks, 2);
    assert.deepEqual(auth.getUser(memberId), noKeyBefore);

    const publicList = JSON.stringify(admin.listAdmin(1, "users", { q: "", page: 1 }));
    assert.ok(!publicList.includes("passwordResetKey")); assert.ok(!publicList.includes(noKeyBefore.passwordResetKey));

    const clearedWithReset = await admin.updateAdminUser(1, memberId, { ...payload, password, clearTwoFactor: true });
    assert.equal(clearedWithReset.twoFactorEnabled, false);
    const clearedToken = await auth.login("member", password); tokens.push(clearedToken);
    const clearedSession = auth.sessionFor(clearedToken)!;
    assert.equal(revealCredential(credentialId, clearedSession.key, memberId, "password").password, "SavedSitePassword");
    assert.equal(revealSiteTotp(siteId, clearedSession.key, memberId).code, generateTotp(siteSecret).code);

    const reEnrollment = await auth.startTwoFactor(clearedSession, password);
    auth.enableTwoFactor(clearedSession, generateTotp(reEnrollment.secret).code);
    const enrolledAgain = auth.getUser(memberId)!;
    const clearedWithoutReset = await admin.updateAdminUser(1, memberId, { ...payload, clearTwoFactor: true });
    const clearedRecord = auth.getUser(memberId)!;
    assert.equal(clearedWithoutReset.twoFactorEnabled, false);
    assert.equal(clearedRecord.totpSecret, null);
    assert.equal(clearedRecord.totpLastStep, -1);
    assert.deepEqual(clearedRecord.recoveryCodes, []);
    assert.equal(clearedRecord.verifier, enrolledAgain.verifier);
    assert.equal(auth.sessionFor(clearedToken), null);
    assert.ok(clearedSession.key.every((byte) => byte === 0));
    const clearedLogin = await auth.login("member", password); tokens.push(clearedLogin);
    assert.equal(revealCredential(credentialId, auth.sessionFor(clearedLogin)!.key, memberId, "password").password, "SavedSitePassword");

    const emptyToken = await auth.register({ ...profile, username: "empty", password }); tokens.push(emptyToken);
    const emptyId = auth.sessionFor(emptyToken)!.userId; auth.lockSession(emptyToken);
    await admin.updateAdminUser(1, emptyId, { ...payload, username: "empty", password: nextPassword });
    const emptyChanged = await auth.login("empty", nextPassword); tokens.push(emptyChanged);
    admin.setUserStatus(1, emptyId, 0);
    const cache = globalThis as typeof globalThis & { mistDbVersion?: number }; cache.mistDbVersion = 0;
    assert.equal(auth.getUser(emptyId)!.status, 0); assert.equal(auth.getUser(1)!.status, 1);

    // Protected ID 1 still edits its own account/profile/password through personal settings.
    assert.equal(auth.updateAccountInfo(1, { username: "root_updated", email: "root@example.com" }).email, "root@example.com");
    assert.equal(auth.updateProfile(1, { ...profile, spaceName: "Root space" }).spaceName, "Root space");
    const rootCredential = saveCredential({ title: "Root credential", username: "root", password: "RootSavedPassword" }, rootSession.key, 1);
    const otherRoot = await auth.login("root_updated", password); tokens.push(otherRoot);
    await assert.rejects(auth.changePassword(rootSession, "WrongPassword2026", nextPassword), /当前账号密码不正确/);
    await auth.changePassword(rootSession, password, nextPassword);
    assert.equal(auth.sessionFor(rootToken), rootSession); assert.equal(auth.sessionFor(otherRoot), null);
    assert.equal(revealCredential(rootCredential, rootSession.key, 1, "password").password, "RootSavedPassword");
    const rootNew = await auth.login("root_updated", nextPassword); tokens.push(rootNew);
    await assert.rejects(auth.login("root_updated", password), isError(401));
    assert.deepEqual(db().$client.prepare("PRAGMA foreign_key_check").all(), []);
  } finally { for (const token of tokens) auth.lockSession(token); db().$client.close(); }
});
