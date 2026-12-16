import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { accountInfoInput } from "../src/lib/account";
import { generateTotp } from "../src/server/crypto";

test("account info normalizes username and email, and rejects unrelated fields", () => {
  assert.deepEqual(accountInfoInput.parse({ username: " New_Name ", email: " owner@example.com " }), { username: "new_name", email: "owner@example.com" });
  assert.equal(accountInfoInput.parse({ username: "owner", email: "  " }).email, "");
  for (const input of [
    {}, { username: "ab", email: "" }, { username: "a b", email: "" }, { username: "a".repeat(33), email: "" },
    { username: "owner", email: "invalid" }, { username: "owner", email: null }, { username: "owner" },
    ...["id", "userId", "role", "password", "certificateAccess", "spaceName"].map((key) => ({ username: "owner", email: "", [key]: "changed" })),
  ]) assert.equal(accountInfoInput.safeParse(input).success, false, JSON.stringify(input));
});

test("renaming preserves identity, sessions, encrypted credentials and two-factor access", async () => {
  process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "mist-account-info-")), "vault.db");
  const { db } = await import("../src/server/db");
  const { users, credentials } = await import("../src/server/schema");
  const { AppError, register, login, sessionFor, lockSession, getUser, updateAccountInfo, startTwoFactor, enableTwoFactor } = await import("../src/server/auth");
  const { saveCredential, revealCredential } = await import("../src/server/repository");
  const password = "account-password-2026";
  const token = await register({ username: "owner", password, spaceName: "My space", spaceIcon: "leaf", spaceDescription: "Private space" }, true);
  let loginToken: string | undefined;
  try {
    const session = sessionFor(token)!;
    const id = session.userId;
    const credentialId = saveCredential({ title: "Secret", username: "site-account", password: "encrypted-password" }, session.key, id);
    const enrollment = await startTwoFactor(session, password);
    const recovery = enableTwoFactor(session, generateTotp(enrollment.secret).code).recoveryCodes;
    const original = getUser(id)!;
    const encrypted = db().select().from(credentials).get()!.encrypted;
    db().insert(users).values({ ...original, id: undefined, username: "occupied", authRef: randomUUID() }).run();
    const updated = updateAccountInfo(id, accountInfoInput.parse({ username: " New_Owner ", email: "new@example.com" }));
    assert.equal(updated.id, id);
    assert.equal(updated.username, "new_owner");
    assert.equal(updated.email, "new@example.com");
    assert.equal(updated.twoFactorEnabled, true);
    assert.deepEqual(getUser(id), { ...original, username: "new_owner", email: "new@example.com" });
    assert.equal(sessionFor(token), session);
    assert.equal(db().select().from(credentials).get()!.encrypted, encrypted);
    assert.equal(revealCredential(credentialId, session.key, id, "password").password, "encrypted-password");
    assert.throws(() => updateAccountInfo(id, { username: "occupied", email: "lost@example.com" }), (error: unknown) => error instanceof AppError && error.status === 409);
    assert.equal(getUser(id)!.email, "new@example.com");
    assert.equal(getUser(id)!.username, "new_owner");
    await assert.rejects(login("owner", password, recovery[0]), (error: unknown) => error instanceof AppError && error.status === 401);
    loginToken = await login("new_owner", password, recovery[0]);
    assert.equal(sessionFor(loginToken)!.userId, id);
    assert.equal(revealCredential(credentialId, sessionFor(loginToken)!.key, id, "password").password, "encrypted-password");
    assert.equal(updateAccountInfo(id, { username: "new_owner", email: "" }).email, "");
  } finally { lockSession(token); lockSession(loginToken); db().$client.close(); }
});
