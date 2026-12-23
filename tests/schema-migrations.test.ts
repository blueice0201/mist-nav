import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { createDatabaseSchema } from "../src/server/database-schema";
import { MAX_PINNED_SITES } from "../src/lib/site-limits";
import { DEFAULT_STORAGE_QUOTA_MB, MAX_STORAGE_QUOTA_MB } from "../src/lib/storage-quota";
import { inventoriesMatch, inventoryFromSchemaSql, planSchemaUpgrade, readInventory, readMigrationDirectory, resolveMigrationDirectory } from "../src/server/schema-migrations";

const limits = { maxPinnedSites: MAX_PINNED_SITES, defaultQuotaMb: DEFAULT_STORAGE_QUOTA_MB, maxQuotaMb: MAX_STORAGE_QUOTA_MB };
const files = readMigrationDirectory(resolveMigrationDirectory());

test("phase 1 is the current schema without the site monitor column", () => {
  const latest = new Database(":memory:");
  const phaseOne = new Database(":memory:");
  try {
    latest.pragma("foreign_keys = ON");
    createDatabaseSchema(latest, limits);
    phaseOne.pragma("foreign_keys = ON");
    createDatabaseSchema(phaseOne, limits);
    phaseOne.exec("ALTER TABLE sites DROP COLUMN monitor");
    phaseOne.exec("ALTER TABLE notes DROP COLUMN title");
    phaseOne.exec("ALTER TABLE notes DROP COLUMN weigh");
    phaseOne.exec("DROP TABLE note_link_visitors; ALTER TABLE note_links DROP COLUMN visit_count; ALTER TABLE note_links DROP COLUMN visitor_count");
    assert.equal(inventoriesMatch(inventoryFromSchemaSql(files.schemaSql), readInventory(latest)), true);
    assert.equal(inventoriesMatch(inventoryFromSchemaSql(files.baselineSql), readInventory(phaseOne)), true);
    assert.equal(inventoriesMatch(inventoryFromSchemaSql(files.schemaSql), readInventory(phaseOne)), false);
  } finally {
    latest.close();
    phaseOne.close();
  }
});

test("upgrade plan stamps the latest schema and migrates phase 1", () => {
  const migrations = files.migrations.map(({ name, version }) => ({ name, version }));
  const latest = planSchemaUpgrade({ hasApplicationTables: true, hasMetadata: false, appliedVersions: [], baselineName: null, matchesLatest: true, matchesBaseline: false, migrations });
  assert.deepEqual(latest.stamp.map((stamp) => stamp.version), [1, 2, 3, 4]);
  assert.deepEqual(latest.execute, []);
  const phaseOne = planSchemaUpgrade({ hasApplicationTables: true, hasMetadata: false, appliedVersions: [], baselineName: null, matchesLatest: false, matchesBaseline: true, migrations });
  assert.deepEqual(phaseOne.stamp, [{ version: 1, name: "schema.sql" }]);
  assert.deepEqual(phaseOne.execute.map((migration) => migration.version), [2, 3, 4]);
  const recorded = planSchemaUpgrade({ hasApplicationTables: true, hasMetadata: true, appliedVersions: [1], baselineName: "schema.sql", matchesLatest: false, matchesBaseline: true, migrations });
  assert.deepEqual(recorded.execute.map((migration) => migration.version), [2, 3, 4]);
  const current = planSchemaUpgrade({ hasApplicationTables: true, hasMetadata: true, appliedVersions: [1], baselineName: "schema.sql", matchesLatest: true, matchesBaseline: false, migrations });
  assert.deepEqual(current.execute, []);
  assert.deepEqual(current.stamp.map((stamp) => stamp.version), [2, 3, 4]);
  const unknown = planSchemaUpgrade({ hasApplicationTables: true, hasMetadata: false, appliedVersions: [], baselineName: null, matchesLatest: false, matchesBaseline: false, migrations });
  assert.equal(unknown.action, "reject");
});
