import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";

test("storage usage tracks per-user deltas, and survives quota edits and reconnects", async () => {
  process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "mist-storage-usage-")), "vault.db");
  const { db } = await import("../src/server/db");
  const { attachments, memos, users } = await import("../src/server/schema");
  const { listAdmin, setStorageQuota } = await import("../src/server/admin");
  const account = { salt: "salt", verifier: "verifier", spaceName: "Space", spaceIcon: "mist", spaceDescription: "", createdAt: 1 };
  const admin = db().insert(users).values({ ...account, authRef: "root", username: "root", role: "admin" }).returning({ id: users.id }).get().id;
  const member = db().insert(users).values({ ...account, authRef: "member", username: "member", role: "user", storageQuotaMb: 400 }).returning({ id: users.id }).get().id;
  const unused = db().insert(users).values({ ...account, authRef: "unused", username: "unused", role: "user" }).returning({ id: users.id }).get().id;
  db().insert(memos).values({ userId: member, text: "中😀", synced: true }).run();
  db().insert(memos).values({ userId: unused, text: "不计入", synced: false }).run();
  const addAttachment = (scope: string, size: number) => db().insert(attachments).values({ userId: member, scope, name: "sample", type: "text/plain", data: "test", size })
    .returning({ id: attachments.id }).get().id;
  const memoFile = addAttachment("memo", 25);
  const otherFile = addAttachment("profile", 999);
  const cache = globalThis as typeof globalThis & { mistDbVersion?: number };
  const storage = () => db().select({ id: users.id, used: users.storageUsedBytes }).from(users).orderBy(users.id).all().map(({ used }) => used);
  try {
    assert.deepEqual(storage(), [0, 32, 0]);
    setStorageQuota(admin, member, 0);
    const [row] = listAdmin(admin, "users", { q: "member", page: 1 }).items;
    assert.ok(row && "storageQuotaMb" in row);
    assert.equal(row.storageQuotaMb, 0);
    assert.equal(row.storageUsedBytes, 32);
    db().update(attachments).set({ userId: unused, size: 50 }).where(eq(attachments.id, memoFile)).run();
    assert.deepEqual(storage(), [0, 7, 50]);
    db().update(attachments).set({ scope: "memo", size: 2 }).where(eq(attachments.id, otherFile)).run();
    db().delete(memos).where(eq(memos.userId, member)).run();
    assert.deepEqual(storage(), [0, 2, 50]);
    assert.throws(() => db().transaction(() => {
      db().delete(attachments).where(eq(attachments.id, otherFile)).run();
      assert.deepEqual(storage(), [0, 0, 50]);
      throw new Error("rollback");
    }), /rollback/);
    assert.deepEqual(storage(), [0, 2, 50]);
    db().delete(users).where(eq(users.id, unused)).run();
    cache.mistDbVersion = 0;
    assert.deepEqual(storage(), [0, 2]);
    db().delete(attachments).where(eq(attachments.id, otherFile)).run();
    assert.deepEqual(storage(), [0, 0]);
  } finally { db().$client.close(); }
});
