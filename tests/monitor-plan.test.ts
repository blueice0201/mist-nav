import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { LocalDatabaseAdapter } from "../src/server/db/local";
import { pruneExpiredNoteLinks, runSiteChecks } from "../src/server/monitor-batch";
import { runCloudflareMonitorTask } from "../src/server/cloudflare/monitor-tasks";
import { monitorTasksFor, runMonitorTasks } from "../src/server/monitor-plan";
import { assertCloudflareMonitorHost } from "../src/server/cloudflare/probe-site";

test("node runs three monitor tasks and cloudflare runs two", async () => {
  assert.deepEqual(monitorTasksFor("node"), ["certificates", "sites", "note-links"]);
  assert.deepEqual(monitorTasksFor("cloudflare"), ["sites", "note-links"]);
  // Cloudflare 部署不运行证书检测任务，显式调用时直接跳过而不是报错。
  assert.deepEqual(await runCloudflareMonitorTask("certificates", {}), { checked: 0, abnormal: 0, skipped: true });
});

test("one monitor run continues after a task fails", async () => {
  const results = await runMonitorTasks("node", async (task) => {
    if (task === "certificates") throw new Error("证书检测失败");
    return { taskName: task };
  });
  assert.equal(results.length, 3);
  assert.equal(results[0].ok, false);
  assert.equal(results[0].error, "证书检测失败");
  assert.equal(results[1].ok, true);
  assert.equal(results[2].ok, true);
});

test("shared site and note-link tasks persist results and skip a held lock", async () => {
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    CREATE TABLE sites (
      id INTEGER PRIMARY KEY, links TEXT NOT NULL, updated_at INTEGER NOT NULL, archived_at INTEGER,
      monitor INTEGER NOT NULL DEFAULT 0,
      status INTEGER NOT NULL DEFAULT 0, checked_at INTEGER, check_error TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE note_links (id INTEGER PRIMARY KEY, expires_at INTEGER);
    CREATE TABLE monitor_locks (name TEXT PRIMARY KEY, token TEXT NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  const links = JSON.stringify(["https://example.com", "https://example.org"]);
  sqlite.prepare("INSERT INTO sites (id, links, updated_at, monitor) VALUES (1, ?, 10, 1)").run(links);
  sqlite.prepare("INSERT INTO note_links (id, expires_at) VALUES (1, 5), (2, NULL), (3, 50)").run();
  const database = new LocalDatabaseAdapter(sqlite);
  const checked = await runSiteChecks(database, {
    now: () => 20,
    probe: async (url) => { if (url.endsWith(".org")) throw new Error("HTTP 500"); },
  });
  assert.deepEqual(checked, { checked: 1, abnormal: 1 });
  const site = sqlite.prepare("SELECT status, checked_at, check_error FROM sites WHERE id = 1").get() as { status: number; checked_at: number; check_error: string };
  assert.equal(site.status, 0);
  assert.equal(site.checked_at, 20);
  assert.match(site.check_error, /example\.org/);
  const pruned = await pruneExpiredNoteLinks(database, 10);
  assert.deepEqual(pruned, { deleted: 1 });
  assert.equal((sqlite.prepare("SELECT count(*) AS count FROM note_links").get() as { count: number }).count, 2);
  sqlite.prepare("INSERT INTO monitor_locks (name, token, expires_at) VALUES ('sites', 'held', ?)").run(Date.now() + 120000);
  const skipped = await runSiteChecks(database, { busy: "skip", now: () => 30, probe: async () => { throw new Error("不应探测"); } });
  assert.equal(skipped.skipped, true);
  assert.equal((sqlite.prepare("SELECT checked_at FROM sites WHERE id = 1").get() as { checked_at: number }).checked_at, 20);
  sqlite.close();
});

test("site checks skip disabled sites and sites checked within three days", async () => {
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    CREATE TABLE sites (
      id INTEGER PRIMARY KEY, links TEXT NOT NULL, updated_at INTEGER NOT NULL, archived_at INTEGER,
      monitor INTEGER NOT NULL DEFAULT 0,
      status INTEGER NOT NULL DEFAULT 0, checked_at INTEGER, check_error TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE monitor_locks (name TEXT PRIMARY KEY, token TEXT NOT NULL, expires_at INTEGER NOT NULL);
  `);
  const now = Date.UTC(2026, 0, 10);
  const day = 86400000;
  const links = JSON.stringify(["https://example.com"]);
  const insert = sqlite.prepare("INSERT INTO sites (id, links, updated_at, monitor, checked_at) VALUES (?, ?, 10, ?, ?)");
  insert.run(1, links, 1, null);
  insert.run(2, links, 0, null);
  insert.run(3, links, 1, now - day);
  insert.run(4, links, 1, now - 3 * day);
  const database = new LocalDatabaseAdapter(sqlite);
  const checked = await runSiteChecks(database, { now: () => now, probe: async () => {} });
  assert.deepEqual(checked, { checked: 2, abnormal: 0 });
  const rows = sqlite.prepare("SELECT id, checked_at FROM sites ORDER BY id").all() as { id: number; checked_at: number | null }[];
  assert.equal(rows[0].checked_at, now);
  assert.equal(rows[1].checked_at, null);
  assert.equal(rows[2].checked_at, now - day);
  assert.equal(rows[3].checked_at, now);
  sqlite.close();
});

test("cloudflare site probe rejects local names and ip literals before connecting", () => {
  assert.throws(() => assertCloudflareMonitorHost("localhost"), /本机/);
  assert.throws(() => assertCloudflareMonitorHost("printer.local"), /本机/);
  assert.throws(() => assertCloudflareMonitorHost("127.0.0.1"), /IP/);
  assert.throws(() => assertCloudflareMonitorHost("[::1]"), /IP/);
  assert.doesNotThrow(() => assertCloudflareMonitorHost("example.com"));
});
