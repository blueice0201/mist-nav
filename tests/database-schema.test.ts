import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabaseSchema } from "../src/server/database-schema";
import Database from "better-sqlite3";

const catalog = (sqlite: Database.Database) => sqlite.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all();

test("database startup refuses old or incomplete table layouts without changing them", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "mist-schema-only-"));
  const { db } = await import("../src/server/db");
  const cache = globalThis as typeof globalThis & { mistDbVersion?: number };
  for (const [name, legacySql, current] of [
    ["single-user", `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO settings VALUES ('salt', 'original');`, false],
    ["owner-id", "ALTER TABLE memos RENAME COLUMN user_id TO owner_id", true],
    ["legacy-note-attachments", "CREATE TABLE note_attachments (id INTEGER PRIMARY KEY)", true],
    ["legacy-attachments", `CREATE TABLE memo_attachments (id TEXT PRIMARY KEY, data BLOB);
      INSERT INTO memo_attachments VALUES ('original', X'01ff');`, true],
    ["pending-totp", `CREATE TABLE legacy_credential_totp (crypto_ref TEXT PRIMARY KEY, encrypted TEXT NOT NULL);
      INSERT INTO legacy_credential_totp VALUES ('original', 'ciphertext');`, true],
    ["old-capacity-column", "ALTER TABLE users RENAME COLUMN storage_used_bytes TO used_bytes", true],
    ["missing-storage-trigger", "DROP TRIGGER memos_storage_usage_update", true],
  ] as const) {
    await t.test(name, () => {
      const path = join(directory, `${name}.db`);
      process.env.DATABASE_PATH = path; cache.mistDbVersion = 0;
      const sqlite = current ? db().$client : new Database(path);
      try {
        sqlite.exec(legacySql);
        const before = sqlite.serialize();
        cache.mistDbVersion = 0;
        assert.throws(() => db(), /不符合当前表结构/);
        assert.deepEqual(sqlite.serialize(), before);
      } finally { sqlite.close(); }
    });
  }
  process.env.DATABASE_PATH = join(directory, "current.db"); cache.mistDbVersion = 0;
  const sqlite = db().$client;
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS total FROM users").pluck().get(), 0);
  assert.equal(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name IN ('migrations', 'memo_attachments', 'legacy_credential_totp')").get(), undefined);
  // A current database may have inert artifacts left by an earlier release. Do
  // not process or drop them, and do not rewrite otherwise valid data on open.
  sqlite.exec(`CREATE TABLE migrations (version INTEGER PRIMARY KEY);
    INSERT INTO migrations VALUES (29);
    CREATE TABLE legacy_credential_totp (crypto_ref TEXT PRIMARY KEY, encrypted TEXT NOT NULL);`);
  const before = catalog(sqlite);
  cache.mistDbVersion = 0;
  assert.deepEqual(catalog(db().$client), before);
  db().$client.close();
});

test("startup upgrades phase 1 with the site monitor migration and leaves other mismatches unchanged", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mist-add-column-"));
  const { db } = await import("../src/server/db");
  const cache = globalThis as typeof globalThis & { mistDbVersion?: number };
  process.env.DATABASE_PATH = join(directory, "current.db");
  cache.mistDbVersion = 0;
  const sqlite = db().$client;
  sqlite.exec(`INSERT INTO users (username, salt, verifier, role, space_name, space_icon, space_description, auth_ref, created_at)
    VALUES ('owner', '', '', 'admin', 'Space', 'mist', '', '', 0)`);
  const userId = sqlite.prepare("SELECT id FROM users").pluck().get();
  sqlite.exec(`INSERT INTO sites (name, description, links, pinned, created_at, updated_at, user_id)
    VALUES ('Existing', 'Notes', '["https://example.com"]', 0, 0, 0, ${userId});
    ALTER TABLE sites DROP COLUMN monitor;
    ALTER TABLE notes DROP COLUMN title;
    ALTER TABLE notes DROP COLUMN weigh;
    DROP TABLE note_link_visitors;
    ALTER TABLE note_links DROP COLUMN visit_count;
    ALTER TABLE note_links DROP COLUMN visitor_count;
    DROP TABLE schema_migrations;`);
  cache.mistDbVersion = 0;
  const upgraded = db().$client;
  assert.equal(upgraded.prepare("SELECT monitor FROM sites").pluck().get(), 0);
  assert.deepEqual(upgraded.prepare("SELECT version, name FROM schema_migrations ORDER BY version").all(), [
    { version: 1, name: "schema.sql" },
    { version: 2, name: "0002_site_monitor.sql" },
    { version: 3, name: "0003_notes_title_weigh.sql" },
    { version: 4, name: "0004_note_link_visits.sql" },
  ]);
  upgraded.exec("DROP TABLE schema_migrations");
  cache.mistDbVersion = 0;
  const stamped = db().$client;
  assert.equal(stamped.prepare("SELECT monitor FROM sites").pluck().get(), 0);
  assert.deepEqual(stamped.prepare("SELECT version FROM schema_migrations ORDER BY version").pluck().all(), [1, 2, 3, 4]);
  stamped.exec("ALTER TABLE sites DROP COLUMN tags");
  const before = stamped.serialize();
  cache.mistDbVersion = 0;
  assert.throws(() => db(), /不符合当前表结构/);
  assert.deepEqual(stamped.serialize(), before);
  stamped.close();
});

test("current schema defaults site tags and note passwords and enforces constraints", () => {
  const sqlite = new Database(":memory:");
  try {
    sqlite.pragma("foreign_keys = ON");
    createDatabaseSchema(sqlite, { maxPinnedSites: 5, defaultQuotaMb: 200, maxQuotaMb: 1024 });
    sqlite.exec(`INSERT INTO users (id, username, salt, verifier, role, space_name, space_icon, space_description, auth_ref, created_at)
      VALUES (1, 'owner', '', '', 'admin', 'Space', 'mist', '', '', 0), (2, 'other', '', '', 'user', 'Other', 'mist', '', '', 0);
      INSERT INTO sites (id, name, description, links, pinned, created_at, updated_at, user_id)
      VALUES (1, 'Existing', 'Notes', '["https://example.com"]', 0, 0, 0, 1);
      INSERT INTO notes (id, user_id, body, created_at, updated_at) VALUES (1, 1, '笔记', 15, 30);
      INSERT INTO attachments (note_id, user_id, scope, name, type, size, data)
        VALUES (1, 1, 'note', 'original.txt', 'text/plain', 5, 'original-path');`);
    assert.equal(sqlite.prepare("SELECT tags FROM sites").pluck().get(), "[]");
    const updateTags = sqlite.prepare("UPDATE sites SET tags = ? WHERE id = 1");
    for (const tags of ["invalid JSON", "{}", '["1","2","3","4","5","6"]']) assert.throws(() => updateTags.run(tags), /CHECK/);
    const tags = '["资源","开发","设计","教程","常看"]';
    updateTags.run(tags);
    assert.equal(sqlite.prepare("SELECT tags FROM sites").pluck().get(), tags);
    assert.deepEqual(sqlite.prepare("SELECT pinned, archived_at, access_password FROM notes").get(), { pinned: 0, archived_at: null, access_password: null });
    assert.throws(() => sqlite.exec("UPDATE notes SET pinned = 2"), /CHECK/);
    assert.throws(() => sqlite.exec("UPDATE notes SET pinned = 1, archived_at = 100"), /CHECK/);
    assert.throws(() => sqlite.exec("UPDATE attachments SET user_id = 2"), /FOREIGN KEY/);
    assert.equal(sqlite.prepare("SELECT storage_used_bytes FROM users WHERE id = 1").pluck().get(), Buffer.byteLength("笔记") + 5);
    sqlite.exec("DELETE FROM notes WHERE id = 1");
    assert.equal(sqlite.prepare("SELECT count(*) FROM attachments").pluck().get(), 0);
    assert.equal(sqlite.prepare("SELECT storage_used_bytes FROM users WHERE id = 1").pluck().get(), 0);
    const syncColumns = sqlite.prepare("PRAGMA table_info(sync_links)").all() as { name: string; pk: number }[];
    assert.equal(syncColumns.filter((column) => column.pk > 0).length, 6);
    assert.ok(syncColumns.some((column) => column.name === "target_user_id" && column.pk > 0));
    assert.ok(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'sync_links_peer_item'").get());
  } finally { sqlite.close(); }
});
