import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { profileInput, registerInput } from "../src/lib/account";

test("user email is optional, validated and trimmed", () => {
  const profile = { spaceName: "Space", spaceIcon: "mist", spaceDescription: "" };
  assert.equal(profileInput.parse(profile).email, undefined);
  assert.equal(profileInput.parse({ ...profile, email: "   " }).email, "");
  assert.equal(profileInput.parse({ ...profile, email: " owner@example.com " }).email, "owner@example.com");
  for (const email of ["invalid", "a".repeat(321), null]) {
    assert.equal(profileInput.safeParse({ ...profile, email }).success, false);
    assert.equal(registerInput.safeParse({ ...profile, username: "owner", password: "email-test-123", email }).success, false);
  }
});

test("email survives profile updates and backups, and remains independent of certificate notifications", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mist-user-email-"));
  process.env.DATABASE_PATH = join(directory, "vault.db");
  const { db } = await import("../src/server/db");
  const { register, sessionFor, lockSession, getUser, userProfile, updateProfile } = await import("../src/server/auth");
  const { saveCertificate, getVault, exportVault } = await import("../src/server/repository");
  const { listAdmin } = await import("../src/server/admin");
  const profile = { spaceName: "Space", spaceIcon: "mist", spaceDescription: "" };
  const token = await register({ ...profile, username: "owner", password: "email-test-password-123" }, true);
  const userId = sessionFor(token)!.userId;
  const cache = globalThis as typeof globalThis & { mistDbVersion?: number };
  try {
    assert.equal(userProfile(getUser(userId)!).email, "");
    assert.equal(updateProfile(userId, { ...profile, email: "owner@example.com" }).email, "owner@example.com");
    assert.equal(updateProfile(userId, profile).email, "owner@example.com");
    const id = saveCertificate({ name: "TLS", url: "https://example.com", notifyEmail: "custom@example.com" }, userId);
    updateProfile(userId, { ...profile, email: "changed@example.com" });
    assert.equal(getVault(userId).certificates[0].notifyEmail, "custom@example.com");
    saveCertificate({ name: "Updated TLS", url: "https://example.com", notifyEmail: "edited@example.com" }, userId, id);
    assert.equal(getVault(userId).certificates[0].notifyEmail, "edited@example.com");
    assert.equal(userProfile(getUser(userId)!).email, "changed@example.com");
    const listedUser = listAdmin(userId, "users", { q: "owner", page: 1 }).items[0];
    assert.ok("email" in listedUser);
    assert.equal(listedUser.email, "changed@example.com");
    const backup = exportVault(userId);
    assert.equal(backup.account.email, "changed@example.com");
    cache.mistDbVersion = 0;
    assert.equal(getUser(userId)!.email, "changed@example.com");
    lockSession(token);
    for (const legacy of [false, true]) {
      const backupPath = join(directory, legacy ? "old-backup.json" : "backup.json");
      const destination = join(directory, legacy ? "old-restored.db" : "restored.db");
      const account: Partial<typeof backup.account> = { ...backup.account };
      if (legacy) delete account.email;
      writeFileSync(backupPath, JSON.stringify({ ...backup, account }));
      const recovery = spawnSync(process.execPath, ["scripts/restore.mjs", backupPath, destination], { encoding: "utf8" });
      assert.equal(recovery.status, 0, recovery.stderr);
      process.env.DATABASE_PATH = destination;
      cache.mistDbVersion = 0;
      // Offline recovery uses historical text IDs; opening it exercises the
      // integer-ID rebuild as well as normal schema initialization.
      assert.equal(getUser(1)!.email, legacy ? "" : "changed@example.com");
      assert.equal(getVault(1).certificates[0].notifyEmail, "edited@example.com");
      assert.deepEqual(db().$client.prepare("PRAGMA foreign_key_check").all(), []);
    }
    assert.equal(updateProfile(1, { ...profile, email: "" }).email, "");
  } finally { lockSession(token); db().$client.close(); }
});
