import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";

test("remote sync writes records to the selected target user", { timeout: 120000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "mist-remote-sync-"));
  process.env.DATABASE_PATH = join(directory, "vault.db");
  const state = globalThis as typeof globalThis & {
    mistDb?: { $client: { close(): void } }; mistDbVersion?: number; mistObjectStorage?: unknown;
    mistDatabaseAdapter?: unknown; mistDatabaseSource?: unknown; mistKeyProvider?: unknown;
  };
  state.mistDb?.$client.close();
  state.mistDb = undefined;
  state.mistDbVersion = 0;
  state.mistObjectStorage = undefined;
  state.mistDatabaseAdapter = undefined;
  state.mistDatabaseSource = undefined;
  state.mistKeyProvider = undefined;

  const { register, sessionFor } = await import("../src/server/auth");
  const { db } = await import("../src/server/db");
  const { users, sites, categories, notes, attachments, certificates } = await import("../src/server/schema");
  const { saveCategory, saveSite, revealCredential, revealSiteLogin } = await import("../src/server/repository");
  const { saveCertificate } = await import("../src/server/repository");
  const { getSiteSettings, saveSiteSettings } = await import("../src/server/site-settings");
  const { saveNote } = await import("../src/server/notes");
  const { getObjectStorage } = await import("../src/server/storage/provider");
  const { newStorageKey } = await import("../src/server/storage/keys");
  const { decrypt } = await import("../src/server/crypto");
  const { siteTotpContext } = await import("../src/server/site-totp");
  const { getDatabase } = await import("../src/server/db/provider");
  const { unwrapPasswordKeyAsync } = await import("../src/server/password-reset-key-async");
  const { assertSyncTarget, handshake, ingest, issueSyncKey, present, pushItem, syncKeyStatus, targetUsers } = await import("../src/server/sync-transfer");
  const { SYSTEM_VERSION } = await import("../src/lib/version");

  assert.throws(() => assertSyncTarget("http://169.254.169.254/latest"), /不能作为同步目标/);
  assert.throws(() => assertSyncTarget("http://evil.example"), /请使用 HTTPS/);
  assert.equal(assertSyncTarget("http://mist:3000").origin, "http://mist:3000");
  assert.equal(assertSyncTarget("https://nav.example.com/admin").origin, "https://nav.example.com");

  const sourceToken = await register({ username: "sync-source", password: "monitor-password-123", spaceName: "Source", spaceIcon: "mist", spaceDescription: "" }, true);
  const source = sessionFor(sourceToken)!;
  saveSiteSettings({ ...getSiteSettings(), registrationOpen: true });
  const targetToken = await register({ username: "sync-target", password: "monitor-password-123", spaceName: "Target", spaceIcon: "mist", spaceDescription: "" });
  const target = sessionFor(targetToken)!;
  db().update(users).set({ notesAccess: "enabled", certificateAccess: "enabled" }).where(eq(users.id, target.userId)).run();

  const parentId = saveCategory({ name: "工作", icon: "briefcase" }, source.userId);
  const childId = saveCategory({ name: "项目", icon: "code", parentId }, source.userId);
  const siteId = saveSite({
    name: "Website", description: "说明", categoryId: childId, credentialId: null, pinned: true, links: ["https://example.com"], tags: ["常用"],
    newCredential: { title: "账号", username: "ada", password: "secret-pass" }, totpSecret: "JBSWY3DPEHPK3PXP",
  }, source.key, source.userId);
  const certificateId = saveCertificate({ name: "主站", url: "https://example.com", notifyEmail: "ops@example.com" }, source.userId);
  const storage = await getObjectStorage();
  const objectKey = newStorageKey();
  const bytes = new TextEncoder().encode("hello");
  await storage.put({ key: objectKey, body: bytes, contentType: "text/plain", size: bytes.byteLength });
  const note = await saveNote(source, {
    body: "同步笔记", manifest: { items: [{ kind: "file", key: "file-0" }] },
    uploads: new Map([["file-0", { name: "a.txt", type: "text/plain", size: bytes.byteLength, data: objectKey }]]),
  });

  const deps = { database: await getDatabase(), storage, accountKey: unwrapPasswordKeyAsync };
  const issued = await issueSyncKey(deps, "generate");
  const sourceOrigin = "https://source.example.com";
  const targetUrl = "https://nav.example.com";
  const push = (module: "categories" | "sites" | "certificates" | "notes", id: number, targetUserId = target.userId, token = issued.secret, url = targetUrl) =>
    pushItem(deps, source.userId, source.key, { targetUrl: url, token, sourceOrigin, module, id, targetUserId });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) as { module?: string; item?: Record<string, unknown> } : null;
    if (body?.module === "sites") assert.equal("credential" in (body.item ?? {}), false);
    if (url.pathname.endsWith("/handshake")) return Response.json(await handshake(deps, headers.get("authorization"), headers.get("x-mist-system-version")));
    if (url.pathname.endsWith("/users")) return Response.json(await targetUsers(deps, headers.get("authorization"), headers.get("x-mist-system-version")));
    if (url.pathname.endsWith("/present")) return Response.json(await present(deps, headers.get("authorization"), url.searchParams, headers.get("x-mist-system-version")));
    if (url.pathname.endsWith("/ingest")) return Response.json(await ingest(deps, headers.get("authorization"), JSON.parse(String(init?.body)), headers.get("x-mist-system-version")));
    return originalFetch(input, init);
  };
  try {
    assert.match(issued.secret, /^[A-Za-z0-9_-]{43}$/);

    const status = await syncKeyStatus(deps);
    assert.equal(status.configured, true);
    const listed = await targetUsers(deps, `Bearer ${issued.secret}`, SYSTEM_VERSION);
    assert.ok(listed.users.some((user) => user.id === target.userId));
    assert.equal(listed.users.every((user) => "email" in user), false);

    const remoteParent = await push("categories", parentId);
    const remoteChild = await push("categories", childId);
    const remoteSite = await push("sites", siteId);
    const remoteCertificate = await push("certificates", certificateId);
    const remoteNote = await push("notes", note.id);
    assert.equal(remoteParent.status, "created");

    assert.equal(db().select().from(categories).where(eq(categories.userId, source.userId)).all().length, 2);
    assert.equal(db().select().from(categories).where(eq(categories.userId, target.userId)).all().length, 2);
    const copiedChild = db().select().from(categories).where(eq(categories.id, remoteChild.id)).get()!;
    assert.equal(copiedChild.userId, target.userId);
    assert.equal(copiedChild.parentId, remoteParent.id);
    assert.notEqual(remoteChild.id, childId);

    assert.equal(db().select().from(sites).where(eq(sites.userId, source.userId)).all().length, 1);
    const copiedSite = db().select().from(sites).where(eq(sites.id, remoteSite.id)).get()!;
    assert.equal(copiedSite.userId, target.userId);
    assert.equal(copiedSite.categoryId, remoteChild.id);
    assert.notEqual(copiedSite.id, siteId);
    assert.equal(copiedSite.clickCount, 0);
    assert.equal(copiedSite.status, 0);
    assert.equal(copiedSite.credentialId, null);
    assert.equal(copiedSite.loginUsername, "");
    assert.equal(copiedSite.hasLoginPassword, false);
    assert.equal(decrypt(copiedSite.totpSecret!, target.key, siteTotpContext(copiedSite.totpRef)), "JBSWY3DPEHPK3PXP");
    assert.equal(revealCredential(db().select().from(sites).where(eq(sites.id, siteId)).get()!.credentialId!, source.key, source.userId, "password").password, "secret-pass");
    assert.equal(revealSiteLogin(siteId, source.key, source.userId).password, "secret-pass");

    const copiedCertificate = db().select().from(certificates).where(eq(certificates.id, remoteCertificate.id)).get()!;
    assert.equal(copiedCertificate.userId, target.userId);
    assert.equal(copiedCertificate.notifyEmail, "ops@example.com");
    assert.equal(copiedCertificate.status, 0);
    assert.equal(copiedCertificate.issuer, "");

    const copiedNote = db().select().from(notes).where(eq(notes.id, remoteNote.id)).get()!;
    assert.equal(copiedNote.userId, target.userId);
    assert.equal(copiedNote.body, "同步笔记");
    assert.equal(copiedNote.accessPassword, null);
    const copiedFile = db().select().from(attachments).where(eq(attachments.noteId, remoteNote.id)).get()!;
    const stored = await storage.get(copiedFile.storageKey || copiedFile.data);
    assert.equal(new TextDecoder().decode(await new Response(stored!.body).arrayBuffer()), "hello");

    const again = await push("sites", siteId);
    assert.equal(again.status, "unchanged");
    assert.equal(again.id, remoteSite.id);
    assert.equal(db().select().from(sites).where(eq(sites.userId, target.userId)).all().length, 1);

    db().delete(sites).where(eq(sites.id, remoteSite.id)).run();
    db().delete(certificates).where(eq(certificates.id, remoteCertificate.id)).run();
    db().delete(notes).where(eq(notes.id, remoteNote.id)).run();
    const restoredSite = await push("sites", siteId);
    const restoredCertificate = await push("certificates", certificateId);
    const restoredNote = await push("notes", note.id);
    assert.equal(restoredSite.status, "created");
    assert.notEqual(restoredSite.id, remoteSite.id);
    assert.equal(restoredCertificate.status, "created");
    assert.notEqual(restoredCertificate.id, remoteCertificate.id);
    assert.equal(restoredNote.status, "created");
    assert.notEqual(restoredNote.id, remoteNote.id);
    assert.equal(db().select().from(sites).where(eq(sites.userId, target.userId)).all().length, 1);
    assert.equal(db().select().from(certificates).where(eq(certificates.userId, target.userId)).all().length, 1);
    assert.equal(db().select().from(notes).where(eq(notes.userId, target.userId)).all().length, 1);

    db().update(categories).set({ name: "工作台" }).where(eq(categories.id, parentId)).run();
    const renamed = await push("categories", parentId);
    assert.equal(renamed.status, "updated");
    assert.equal(renamed.id, remoteParent.id);
    assert.equal(db().select().from(categories).where(eq(categories.id, remoteParent.id)).get()!.name, "工作台");

    const database = await getDatabase();
    await database.execute("DELETE FROM sync_links WHERE user_id = ? AND target_user_id = ? AND direction = 'out' AND module = 'categories' AND local_id = ?", [source.userId, target.userId, parentId]);
    const retried = await push("categories", parentId);
    assert.equal(retried.status, "unchanged");
    assert.equal(retried.id, remoteParent.id);

    await database.execute("DELETE FROM sync_links WHERE user_id = ? AND target_user_id = ? AND direction = 'out' AND module = 'categories' AND local_id = ?", [source.userId, target.userId, parentId]);
    db().delete(categories).where(eq(categories.id, remoteParent.id)).run();
    const recreated = await push("categories", parentId);
    assert.equal(recreated.status, "created");
    assert.notEqual(recreated.id, remoteParent.id);

    db().update(notes).set({ body: "同步笔记-改" }).where(eq(notes.id, note.id)).run();
    const edited = await push("notes", note.id);
    assert.equal(edited.status, "updated");
    assert.equal(edited.id, restoredNote.id);
    assert.equal(db().select().from(notes).where(eq(notes.id, restoredNote.id)).get()!.body, "同步笔记-改");
    assert.equal(db().select().from(attachments).where(eq(attachments.noteId, restoredNote.id)).all().length, 1);

    const otherToken = await register({ username: "sync-other", password: "monitor-password-123", spaceName: "Other", spaceIcon: "mist", spaceDescription: "" });
    const other = sessionFor(otherToken)!;
    const otherCopy = await push("categories", parentId, other.userId, issued.secret, "https://other.example.com");
    assert.equal(otherCopy.status, "created");
    assert.equal(db().select().from(categories).where(eq(categories.userId, other.userId)).all().length, 1);
    const outLinks = await database.query<Record<string, unknown>>("SELECT COUNT(*) AS total FROM sync_links WHERE user_id = ? AND direction = 'out' AND module = 'categories' AND local_id = ?", [source.userId, parentId]);
    assert.equal(Number(outLinks[0].total), 2);

    const rotated = await issueSyncKey(deps, "rotate");
    await assert.rejects(() => handshake(deps, `Bearer ${issued.secret}`, SYSTEM_VERSION), /同步密钥无效/);
    const hello = await handshake(deps, `Bearer ${rotated.secret}`, SYSTEM_VERSION);
    assert.equal(hello.systemVersion, SYSTEM_VERSION);
    const notesBefore = db().select().from(notes).where(eq(notes.userId, target.userId)).all().length;
    const attachmentsBefore = db().select().from(attachments).where(eq(attachments.userId, target.userId)).all().length;
    await assert.rejects(() => handshake(deps, `Bearer ${rotated.secret}`, null), /没有提供系统版本/);
    await assert.rejects(() => handshake(deps, `Bearer ${rotated.secret}`, "9.9.9"), /系统版本不一致/);
    await assert.rejects(() => handshake(deps, `Bearer ${rotated.secret}`, "not a version"), /系统版本无效/);
    await assert.rejects(() => ingest(deps, `Bearer ${rotated.secret}`, {
      module: "notes", targetUserId: target.userId,
      item: { body: "不应写入", pinned: false, archived: false, attachments: [] },
    }, null), /没有提供系统版本/);
    await assert.rejects(() => ingest(deps, `Bearer ${rotated.secret}`, {
      module: "notes", targetUserId: target.userId,
      item: { body: "不应写入", pinned: false, archived: false, attachments: [] },
    }, "9.9.9"), /系统版本不一致/);
    assert.equal(db().select().from(notes).where(eq(notes.userId, target.userId)).all().length, notesBefore);
    assert.equal(db().select().from(attachments).where(eq(attachments.userId, target.userId)).all().length, attachmentsBefore);
  } finally { globalThis.fetch = originalFetch; }
});
