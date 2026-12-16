import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { columnSyncPlan, tablesFromSchemaSql } from "../src/server/schema-columns";

const schemaPath = [join(__dirname, "../migrations/schema.sql"), join(__dirname, "../../migrations/schema.sql")].find((path) => existsSync(path));
if (!schemaPath) throw new Error("找不到 migrations/schema.sql");
const schemaSql = readFileSync(schemaPath, "utf8");

test("current schema column parser keeps check constraints on site tags", () => {
  const sites = tablesFromSchemaSql(schemaSql).get("sites");
  const tags = sites?.find((column) => column.name === "tags");
  assert.equal(tags?.type, "TEXT");
  assert.match(tags?.definition ?? "", /NOT NULL DEFAULT '\[\]'/);
  assert.match(tags?.definition ?? "", /CHECK \(/);
  assert.equal(sites?.some((column) => column.name === "PRIMARY"), false);
});

test("only a compatible current table receives missing columns", () => {
  const expected = tablesFromSchemaSql(`
    CREATE TABLE sites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags))
    );
  `);
  const missing = columnSyncPlan(expected, new Map([["sites", [
    { name: "id", type: "INTEGER", pk: 1 },
    { name: "name", type: "TEXT", pk: 0 },
  ]]]));
  assert.deepEqual(missing.blocked, []);
  assert.equal(missing.statements.length, 1);
  assert.match(missing.statements[0], /^ALTER TABLE sites ADD COLUMN tags TEXT NOT NULL DEFAULT '\[\]' CHECK \(json_valid\(tags\)\)$/);

  const renamed = columnSyncPlan(expected, new Map([["sites", [
    { name: "id", type: "INTEGER", pk: 1 },
    { name: "title", type: "TEXT", pk: 0 },
  ]]]));
  assert.deepEqual(renamed.statements, []);
  assert.deepEqual(renamed.blocked, ["sites"]);

  const primary = columnSyncPlan(expected, new Map([["sites", [
    { name: "name", type: "TEXT", pk: 0 },
    { name: "tags", type: "TEXT", pk: 0 },
  ]]]));
  assert.deepEqual(primary.statements, []);
  assert.deepEqual(primary.blocked, ["sites"]);
});
