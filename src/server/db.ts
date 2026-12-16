import Database from "better-sqlite3";
import { getTableColumns, getTableName } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/sqlite-core/utils";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import * as schema from "./schema";
import { MAX_PINNED_SITES } from "../lib/site-limits";
import { DEFAULT_STORAGE_QUOTA_MB, MAX_STORAGE_QUOTA_MB } from "../lib/storage-quota";
import { createDatabaseSchema, requiredDatabaseTriggers } from "./database-schema";
import { databasePath } from "./data-paths";
import { resolveMigrationDirectory, SchemaUpgradeError, upgradeSqliteDatabase } from "./schema-migrations";

export const SCHEMA_VERSION = 45;
type Column = { name: string; type: string; pk: number };

function unsupported(reason: string): never {
  throw new Error(`SQLite 数据库不符合当前表结构（${reason}）。应用不会自动转换旧数据库；请使用当前结构的数据库、从支持的 JSON 备份还原，或配置新的数据库文件。`);
}

function primaryColumnNames(table: object) {
  const names = new Set<string>();
  try {
    for (const key of getTableConfig(table as Parameters<typeof getTableConfig>[0]).primaryKeys) {
      for (const column of key.columns) names.add(column.name);
    }
  } catch { /* single-column primary keys are recorded on the column itself */ }
  return names;
}

function assertCurrentSchema(sqlite: Database.Database, tables: Set<string>, skip = new Set<string>()) {
  for (const table of Object.values(schema)) {
    const name = getTableName(table);
    if (skip.has(name)) continue;
    const actual = sqlite.prepare("SELECT name, type, pk FROM pragma_table_info(?)").all(name) as Column[];
    const expected = Object.values(getTableColumns(table));
    const composite = primaryColumnNames(table);
    if (actual.length !== expected.length || !expected.every((column) => actual.some((entry) =>
      entry.name === column.name && entry.type.toUpperCase() === column.getSQLType().toUpperCase() && !!entry.pk === (column.primary || composite.has(column.name))))) {
      unsupported(`表 ${name}`);
    }
  }
  // Existing, fully upgraded databases can contain inert migration artifacts.
  // Never transform them, and do not open a database with pending legacy data.
  if (tables.has("memo_attachments") || tables.has("note_attachments")
    || (tables.has("legacy_credential_totp") && sqlite.prepare("SELECT 1 FROM legacy_credential_totp LIMIT 1").get())
    || sqlite.prepare("SELECT 1 FROM settings WHERE key IN ('salt', 'verifier') LIMIT 1").get()) {
    unsupported("仍含旧版数据");
  }
  for (const name of ["categories", "credentials", "sites"]) {
    if (sqlite.prepare(`SELECT 1 FROM ${name} WHERE user_id IS NULL LIMIT 1`).get()) unsupported(`表 ${name} 含无所属用户的数据`);
  }
  const triggers = new Set((sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]).map(({ name }) => name));
  if (!requiredDatabaseTriggers.every((name) => triggers.has(name))) unsupported("缺少数据库触发器");
  if (sqlite.prepare("PRAGMA foreign_key_check").get()) unsupported("外键检查失败");
}

// Confirms a SQLite file matches the schema this process can open.
export function validateDatabaseFile(filename: string) {
  if (!existsSync(filename)) throw new Error("SQLite 数据库文件缺失");
  const sqlite = new Database(filename, { readonly: true, fileMustExist: true });
  try {
    sqlite.pragma("busy_timeout = 5000");
    sqlite.pragma("foreign_keys = ON");
    const check = sqlite.pragma("quick_check", { simple: true });
    if (check !== "ok") throw new Error(`SQLite 数据库完整性检查失败（${String(check)}）`);
    const objects = sqlite.prepare("SELECT type, name FROM sqlite_master WHERE name NOT GLOB 'sqlite_*'").all() as { type: string; name: string }[];
    if (!objects.length) throw new Error("SQLite 数据库为空");
    assertCurrentSchema(sqlite, new Set(objects.filter(({ type }) => type === "table").map(({ name }) => name)));
  } finally { sqlite.close(); }
}

function connect() {
  const filename = databasePath();
  mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  const sqlite = new Database(filename);
  try {
    sqlite.pragma("busy_timeout = 5000");
    sqlite.pragma("foreign_keys = ON");
    sqlite.transaction(() => {
      const objects = sqlite.prepare("SELECT type, name FROM sqlite_master WHERE name NOT GLOB 'sqlite_*'").all() as { type: string; name: string }[];
      const tables = new Set(objects.filter(({ type }) => type === "table").map(({ name }) => name));
      const limits = { maxPinnedSites: MAX_PINNED_SITES, defaultQuotaMb: DEFAULT_STORAGE_QUOTA_MB, maxQuotaMb: MAX_STORAGE_QUOTA_MB };
      try {
        upgradeSqliteDatabase(sqlite, resolveMigrationDirectory(), (database) => createDatabaseSchema(database, limits));
      } catch (error) {
        if (error instanceof SchemaUpgradeError) unsupported(error.message);
        throw error;
      }
      assertCurrentSchema(sqlite, tables);
    }).immediate();
    sqlite.pragma("journal_mode = WAL");
  } catch (error) { sqlite.close(); throw error; }
  return drizzle(sqlite, { schema });
}
type Db = ReturnType<typeof connect>;
const globalDb = globalThis as typeof globalThis & { mistDb?: Db; mistDbVersion?: number };
export function db() {
  if (!globalDb.mistDb || globalDb.mistDbVersion !== SCHEMA_VERSION) {
    const connection = connect();
    globalDb.mistDb?.$client.close();
    globalDb.mistDb = connection; globalDb.mistDbVersion = SCHEMA_VERSION;
  }
  return globalDb.mistDb;
}


/**
 * Async database entry point for repositories being migrated to the shared
 * Node/D1 adapter contract. The synchronous Drizzle `db()` export remains
 * available for the compatibility surface during the transition.
 */
export async function database() {
  const { getDatabase } = await import("./db/provider");
  return getDatabase();
}

