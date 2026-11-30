import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { buildBitwardenExport, bitwardenExportFilename, serializeBitwardenExport } from "../src/lib/bitwarden-export";
import { parseBitwardenExport } from "../src/lib/bitwarden-import";

const secret = "export-test-password";
const totp = "JBSWY3DPEHPK3PXP";

test("bitwarden export keeps totp and every url and leaves folders empty", () => {
  const document = buildBitwardenExport([{
    name: "星雨图库", description: "", links: ["https://example.com/a", "https://example.com/b"],
    username: "reader", password: secret, totp, createdAt: Date.parse("2026-06-09T10:48:04.412Z"), updatedAt: Date.parse("2026-11-27T04:57:24.786Z"),
  }], () => "dda646bd-c395-4a51-a413-55cc41b8364f");
  assert.equal(document.encrypted, false);
  assert.deepEqual(document.folders, []);
  assert.equal(document.items.length, 1);
  assert.deepEqual(document.items[0], {
    id: "dda646bd-c395-4a51-a413-55cc41b8364f",
    type: 1,
    reprompt: 0,
    favorite: false,
    creationDate: "2026-06-09T10:48:04.412Z",
    revisionDate: "2026-11-27T04:57:24.786Z",
    collectionIds: null,
    name: "星雨图库",
    notes: null,
    fields: [],
    login: {
      username: "reader",
      password: secret,
      totp,
      uris: [{ uri: "https://example.com/a", match: null }, { uri: "https://example.com/b", match: null }],
      fido2Credentials: [],
    },
    card: null,
    identity: null,
    sshKey: null,
    secureNote: null,
    passwordHistory: [],
  });
  assert.equal(bitwardenExportFilename(new Date(2026, 10, 27, 13, 36, 5)), "bitwarden_export_20261127_133605.json");
  assert.match(serializeBitwardenExport(document), /^\{\n  "encrypted": false/);
  const parsed = parseBitwardenExport(document);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.preview.skipped.length, 0);
  assert.equal(parsed.sites[0].password, secret);
  assert.equal(parsed.sites[0].totpSecret, totp);
  assert.deepEqual(parsed.sites[0].links, ["https://example.com/a", "https://example.com/b"]);
});

test("bitwarden export decrypts the selected user's sites and refuses a missing account key", async () => {
  process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "mist-bitwarden-export-")), "vault.db");
  const { register, sessionFor, getUser } = await import("../src/server/auth");
  const { db } = await import("../src/server/db");
  const { users, sites } = await import("../src/server/schema");
  const { bitwardenExportNeedsKey, importBitwardenSites, readBitwardenExportSites } = await import("../src/server/repository");
  const { unwrapPasswordKeyAsync } = await import("../src/server/password-reset-key-async");
  const { runBitwardenImport } = await import("../src/server/bitwarden-import");
  const { runBitwardenExport } = await import("../src/server/bitwarden-export");
  const token = await register({ username: "owner", password: "bitwarden-export-test-password", spaceName: "Space", spaceIcon: "mist", spaceDescription: "" }, true);
  const session = sessionFor(token)!;
  const document = {
    encrypted: false,
    folders: [{ id: "folder-1", name: "测试" }],
    items: [
      { type: 1, name: "星雨图库", notes: "备注", login: { username: "18953932068", password: secret, totp, uris: [{ uri: "https://example.com/a" }, { uri: "https://example.com/b" }, { uri: "http://example.com/c" }] } },
      { type: 1, name: "只有网址", notes: null, login: { username: "reader", password: "", totp: null, uris: [{ uri: "https://example.com/plain" }] } },
    ],
  };
  const imported = await runBitwardenImport({ userId: session.userId, commit: true, document }, {
    user: async (id: number) => getUser(id) ?? null,
    accountKey: unwrapPasswordKeyAsync,
    save: async (ownerId: number, key: Uint8Array, prepared: Parameters<typeof importBitwardenSites>[2]) => importBitwardenSites(ownerId, key, prepared),
  });
  assert.equal(imported.ok, true);
  const deps = {
    user: async (id: number) => getUser(id) ?? null,
    accountKey: unwrapPasswordKeyAsync,
    needsKey: async (ownerId: number) => bitwardenExportNeedsKey(ownerId),
    read: async (ownerId: number, key: Uint8Array | null) => readBitwardenExportSites(ownerId, key),
  };
  const missing = await runBitwardenExport(999999, deps);
  assert.equal(missing.ok, false);
  if (missing.ok) return;
  assert.equal(missing.status, 404);

  const exported = await runBitwardenExport(session.userId, deps);
  assert.equal(exported.ok, true);
  if (!exported.ok) return;
  assert.equal(exported.count, 2);
  assert.deepEqual(exported.body.folders, []);
  const login = exported.body.items.find((item) => item.name === "星雨图库");
  const plain = exported.body.items.find((item) => item.name === "只有网址");
  assert.ok(login && plain);
  assert.equal(login.login.password, secret);
  assert.equal(login.login.totp, totp);
  assert.equal(login.notes, "备注");
  assert.deepEqual(login.login.uris.map((entry) => entry.uri), ["https://example.com/a", "https://example.com/b", "http://example.com/c"]);
  assert.equal(plain.login.password, "");
  assert.equal(plain.login.totp, null);
  assert.equal(plain.notes, null);
  assert.equal(JSON.stringify(exported.body).includes("测试"), false);
  const roundTrip = parseBitwardenExport(exported.body);
  assert.equal(roundTrip.ok, true);
  if (!roundTrip.ok) return;
  assert.equal(roundTrip.sites.find((item) => item.name === "星雨图库")?.totpSecret, totp);

  db().update(users).set({ passwordResetKey: "" }).where(eq(users.id, session.userId)).run();
  const blocked = await runBitwardenExport(session.userId, deps);
  assert.equal(blocked.ok, false);
  if (blocked.ok) return;
  assert.equal(blocked.status, 409);
  assert.equal(blocked.code, "EXPORT_KEY_UNAVAILABLE");

  db().update(sites).set({ loginEncrypted: null, totpSecret: null, hasLoginPassword: false, hasTotp: false }).where(eq(sites.userId, session.userId)).run();
  const opened = await runBitwardenExport(session.userId, deps);
  assert.equal(opened.ok, true);
  if (!opened.ok) return;
  assert.equal(opened.body.items.find((item) => item.name === "星雨图库")?.login.password, "");
  assert.equal(opened.body.items.find((item) => item.name === "星雨图库")?.login.totp, null);
  assert.equal(opened.body.items.find((item) => item.name === "星雨图库")?.login.uris.length, 3);
});
