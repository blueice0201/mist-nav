import Database from "better-sqlite3";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const BASELINE_VERSION = 1;
export const BASELINE_NAME = "schema.sql";

export type ColumnInfo = { name: string; type: string; pk: number };
export type MigrationScript = { name: string; version: number; sql: string };
export type VersionStamp = { version: number; name: string };
export type UpgradePlan<T extends { name: string; version: number } = MigrationScript> = {
  action: "initialize" | "reject" | "apply";
  reason?: string;
  stamp: VersionStamp[];
  execute: T[];
};

export class SchemaUpgradeError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "SchemaUpgradeError";
  }
}

type MigrationDirectory = { schemaSql: string; baselineSql: string; migrations: MigrationScript[] };

export function resolveMigrationDirectory() {
  let directory = process.cwd();
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(directory, "migrations");
    if (existsSync(join(candidate, "schema.sql")) && existsSync(join(candidate, "baseline.sql"))) return candidate;
    const parent = join(directory, "..");
    if (parent === directory) break;
    directory = parent;
  }
  throw new SchemaUpgradeError("找不到数据库迁移目录");
}

export function readMigrationDirectory(directory: string): MigrationDirectory {
  const schemaFile = join(directory, "schema.sql");
  const baselineFile = join(directory, "baseline.sql");
  if (!existsSync(schemaFile) || !existsSync(baselineFile)) throw new SchemaUpgradeError(`找不到数据库结构文件：${directory}`);
  const files = readdirSync(directory).filter((name) => /^\d{4}_.+\.sql$/i.test(name)).sort();
  const migrations = files.map((name) => ({
    name,
    version: Number(name.slice(0, 4)),
    sql: readFileSync(join(directory, name), "utf8"),
  }));
  const invalid = migrations.filter((migration) => migration.version <= BASELINE_VERSION);
  if (invalid.length) {
    throw new SchemaUpgradeError(`新的 migration 必须从 ${String(BASELINE_VERSION + 1).padStart(4, "0")} 开始：${invalid.map(({ name }) => name).join(", ")}`);
  }
  for (let index = 0; index < migrations.length; index += 1) {
    const expected = BASELINE_VERSION + index + 1;
    if (migrations[index].version !== expected) {
      throw new SchemaUpgradeError(`migration 版本不连续，期望 ${String(expected).padStart(4, "0")}，实际为 ${migrations[index].name}`);
    }
  }
  return {
    schemaSql: readFileSync(schemaFile, "utf8"),
    baselineSql: readFileSync(baselineFile, "utf8"),
    migrations,
  };
}

export function inventoryFromSchemaSql(sql: string) {
  const sqlite = new Database(":memory:");
  try {
    sqlite.exec(sql);
    return readInventory(sqlite);
  } finally {
    sqlite.close();
  }
}

export function readInventory(sqlite: Database.Database) {
  const names = sqlite.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations'
    ORDER BY name
  `).all() as { name: string }[];
  const inventory = new Map<string, ColumnInfo[]>();
  for (const { name } of names) {
    inventory.set(name, sqlite.prepare("SELECT name, type, pk FROM pragma_table_info(?)").all(name) as ColumnInfo[]);
  }
  return inventory;
}

export function inventoriesMatch(expected: Map<string, ColumnInfo[]>, actual: Map<string, ColumnInfo[]>) {
  if (expected.size !== actual.size) return false;
  for (const [table, columns] of expected) {
    const live = actual.get(table);
    if (!live || live.length !== columns.length) return false;
    const byName = new Map(live.map((column) => [column.name, column]));
    for (const column of columns) {
      const found = byName.get(column.name);
      if (!found || found.type.toUpperCase() !== column.type.toUpperCase() || (found.pk > 0) !== (column.pk > 0)) return false;
    }
  }
  return true;
}

function missingStamps(applied: Set<number>, migrations: { name: string; version: number }[]) {
  const stamp: VersionStamp[] = [];
  if (!applied.has(BASELINE_VERSION)) stamp.push({ version: BASELINE_VERSION, name: BASELINE_NAME });
  for (const migration of migrations) {
    if (!applied.has(migration.version)) stamp.push({ version: migration.version, name: migration.name });
  }
  return stamp;
}

export function planSchemaUpgrade<T extends { name: string; version: number }>(input: {
  hasApplicationTables: boolean;
  hasMetadata: boolean;
  appliedVersions: number[];
  baselineName: string | null;
  matchesLatest: boolean;
  matchesBaseline: boolean;
  migrations: T[];
}): UpgradePlan<T> {
  const applied = new Set(input.appliedVersions);
  const migrations = [...input.migrations].sort((left, right) => left.version - right.version);
  if (!input.hasApplicationTables && !input.hasMetadata) return { action: "initialize", stamp: [], execute: [] };
  if (input.hasMetadata) {
    if (input.baselineName !== BASELINE_NAME || !applied.has(BASELINE_VERSION)) {
      return { action: "reject", reason: "该数据库使用旧的 migration 基线，无法自动升级。", stamp: [], execute: [] };
    }
    const known = new Set([BASELINE_VERSION, ...migrations.map((migration) => migration.version)]);
    const max = Math.max(...applied);
    for (let version = 1; version <= max; version += 1) {
      if (!applied.has(version)) {
        return { action: "reject", reason: `migration 版本不连续，缺少 ${String(version).padStart(4, "0")}。`, stamp: [], execute: [] };
      }
    }
    for (const version of applied) {
      if (!known.has(version)) return { action: "reject", reason: `存在当前版本不认识的 migration ${version}。`, stamp: [], execute: [] };
    }
    if (input.matchesLatest) return { action: "apply", stamp: missingStamps(applied, migrations), execute: [] };
    return { action: "apply", stamp: [], execute: migrations.filter((migration) => migration.version > max) };
  }
  if (input.matchesLatest) return { action: "apply", stamp: missingStamps(applied, migrations), execute: [] };
  if (input.matchesBaseline) {
    return { action: "apply", stamp: [{ version: BASELINE_VERSION, name: BASELINE_NAME }], execute: migrations.filter((migration) => !applied.has(migration.version)) };
  }
  return { action: "reject", reason: "该数据库不是阶段 1，也不是当前结构，无法自动升级。", stamp: [], execute: [] };
}

type SqliteLike = Database.Database;

function appliedState(sqlite: SqliteLike) {
  const hasMetadata = Boolean(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get());
  if (!hasMetadata) return { hasMetadata, versions: [] as number[], baselineName: null as string | null };
  const rows = sqlite.prepare("SELECT version, name FROM schema_migrations").all() as { version: number; name: string }[];
  const baseline = rows.find((row) => Number(row.version) === BASELINE_VERSION);
  return { hasMetadata, versions: rows.map((row) => Number(row.version)), baselineName: baseline ? String(baseline.name) : null };
}

function recordStamps(sqlite: SqliteLike, stamps: VersionStamp[], appliedAt: number) {
  sqlite.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at INTEGER NOT NULL
  )`);
  const insert = sqlite.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)");
  for (const stamp of stamps) insert.run(stamp.version, stamp.name, appliedAt);
}

export function upgradeSqliteDatabase(sqlite: SqliteLike, directory: string, createEmpty: (sqlite: SqliteLike) => void) {
  const files = readMigrationDirectory(directory);
  const latest = inventoryFromSchemaSql(files.schemaSql);
  const baseline = inventoryFromSchemaSql(files.baselineSql);
  const names = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[];
  const hasApplicationTables = names.some(({ name }) => name !== "schema_migrations");
  const recorded = appliedState(sqlite);
  const live = hasApplicationTables ? readInventory(sqlite) : new Map<string, ColumnInfo[]>();
  const plan = planSchemaUpgrade({
    hasApplicationTables,
    hasMetadata: recorded.hasMetadata,
    appliedVersions: recorded.versions,
    baselineName: recorded.baselineName,
    matchesLatest: hasApplicationTables && inventoriesMatch(latest, live),
    matchesBaseline: hasApplicationTables && inventoriesMatch(baseline, live),
    migrations: files.migrations,
  });
  if (plan.action === "reject") throw new SchemaUpgradeError(plan.reason ?? "无法自动升级");
  const appliedAt = Date.now();
  if (plan.action === "initialize") {
    createEmpty(sqlite);
    recordStamps(sqlite, missingStamps(new Set(), files.migrations), appliedAt);
    return { stamped: missingStamps(new Set(), files.migrations).map((stamp) => stamp.name), executed: [] as string[] };
  }
  recordStamps(sqlite, plan.stamp, appliedAt);
  for (const migration of plan.execute) {
    sqlite.exec(migration.sql);
    recordStamps(sqlite, [{ version: migration.version, name: migration.name }], appliedAt);
  }
  return { stamped: plan.stamp.map((stamp) => stamp.name), executed: plan.execute.map((migration) => migration.name) };
}
