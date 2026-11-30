import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inventoriesMatch, inventoryFromSchemaSql, planSchemaUpgrade, readMigrationDirectory } from "../src/server/schema-migrations.ts";

const BASELINE_VERSION = 1;
const BASELINE_NAME = "schema.sql";
const root = fileURLToPath(new URL("../", import.meta.url));
const wranglerBin = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));

export function loadMigrations(migrationDirectory) {
  return readMigrationDirectory(migrationDirectory);
}

export function applicationTableNames(tableNames) {
  return tableNames.filter((name) => name !== "schema_migrations" && !name.startsWith("sqlite_") && !name.startsWith("_cf_"));
}

function loadWranglerConfig(configPath) {
  try {
    return JSON.parse(readFileSync(configPath, "utf8"));
  } catch (error) {
    throw new Error(`无法读取 Wrangler 配置 ${configPath}：${error instanceof Error ? error.message : error}`);
  }
}

function configForWrangler(configPath) {
  const config = loadWranglerConfig(configPath);
  const database = config.d1_databases?.[0];
  const databaseName = database?.database_name?.trim();
  if (!databaseName) throw new Error("Wrangler 配置缺少 D1 database_name。");

  const databaseId = database.database_id?.trim() ?? "";
  if (databaseId && !databaseId.includes("<")) {
    return { databaseName, configPath, cleanup() {} };
  }

  const envId = process.env.D1_DATABASE_ID?.trim() || process.env.CLOUDFLARE_D1_DATABASE_ID?.trim();
  if (!envId) {
    throw new Error("Wrangler 配置缺少真实的 D1 database_id。构建环境需要设置 D1_DATABASE_ID。");
  }
  database.database_id = envId;
  const directory = mkdtempSync(resolve(tmpdir(), "mist-wrangler-"));
  const file = resolve(directory, "wrangler.json");
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  return {
    databaseName,
    configPath: file,
    cleanup() {
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

function sqlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function baselineSql(appliedAt = Date.now()) {
  return `CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at INTEGER NOT NULL
);
INSERT INTO schema_migrations (version, name, applied_at) VALUES (${BASELINE_VERSION}, ${sqlString(BASELINE_NAME)}, ${appliedAt});
`;
}

function migrationSql(migration, appliedAt = Date.now()) {
  const body = migration.sql.trim().replace(/;?\s*$/, ";");
  return `${body}
INSERT INTO schema_migrations (version, name, applied_at) VALUES (${migration.version}, ${sqlString(migration.name)}, ${appliedAt});
`;
}

function runWrangler(args, { capture = false, configPath } = {}) {
  const result = spawnSync(process.execPath, [wranglerBin, "--config", configPath, ...args], {
    cwd: root,
    env: process.env,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = [result.stderr, result.stdout].filter(Boolean).join("\n").trim();
    throw new Error(detail || `wrangler ${args.join(" ")} 执行失败`);
  }
  return result.stdout ?? "";
}

function parseWranglerJson(stdout) {
  const stripped = stdout.replace(/\u001b\[[0-9;]*m/g, "");
  const start = stripped.search(/^\s*[\[{]/m);
  if (start < 0) throw new Error(`无法解析 D1 查询结果：${stripped.trim()}`);
  return JSON.parse(stripped.slice(start));
}

function queryRows(databaseName, sql, configPath) {
  const stdout = runWrangler(["d1", "execute", databaseName, "--remote", "--json", "--command", sql], { capture: true, configPath });
  const parsed = parseWranglerJson(stdout);
  const entries = Array.isArray(parsed) ? parsed : [parsed];
  const rows = [];
  for (const entry of entries) {
    if (!Array.isArray(entry?.results)) throw new Error(`D1 查询没有返回结果：${stdout.trim()}`);
    rows.push(...entry.results);
  }
  return rows;
}

function remoteInventory(databaseName, tableNames, configPath) {
  const inventory = new Map();
  for (const table of applicationTableNames(tableNames)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) throw new Error(`无法识别的表名：${table}`);
    const columns = queryRows(databaseName, `SELECT name, type, pk FROM pragma_table_info('${table}')`, configPath);
    inventory.set(table, columns.map((column) => ({ name: String(column.name), type: String(column.type), pk: Number(column.pk) })));
  }
  return inventory;
}

function stampSql(stamps, appliedAt = Date.now()) {
  const inserts = stamps.map((stamp) => `INSERT INTO schema_migrations (version, name, applied_at) VALUES (${stamp.version}, ${sqlString(stamp.name)}, ${appliedAt});`).join("\n");
  return `CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at INTEGER NOT NULL
);
${inserts}
`;
}

function executeFile(databaseName, sql, configPath) {
  const directory = mkdtempSync(resolve(tmpdir(), "mist-d1-"));
  const file = resolve(directory, "migration.sql");
  try {
    writeFileSync(file, sql);
    runWrangler(["d1", "execute", databaseName, "--remote", "--yes", "--file", file], { configPath });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function applyRemoteD1Schema({ configPath = resolve(root, "wrangler.jsonc"), migrationDirectory = resolve(root, "migrations") } = {}) {
  const resolved = configForWrangler(configPath);
  try {
    const { databaseName } = resolved;
    const { schemaSql, baselineSql: phaseOneSql, migrations } = loadMigrations(migrationDirectory);
    const tableNames = queryRows(
      databaseName,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      resolved.configPath,
    ).map((row) => String(row.name));
    const applied = tableNames.includes("schema_migrations")
      ? queryRows(databaseName, "SELECT version, name FROM schema_migrations ORDER BY version", resolved.configPath)
      : [];
    const hasApplicationTables = applicationTableNames(tableNames).length > 0;
    const live = hasApplicationTables ? remoteInventory(databaseName, tableNames, resolved.configPath) : new Map();
    const baselineRecord = applied.find((row) => Number(row.version) === BASELINE_VERSION);
    const plan = planSchemaUpgrade({
      hasApplicationTables,
      hasMetadata: tableNames.includes("schema_migrations"),
      appliedVersions: applied.map((row) => Number(row.version)),
      baselineName: baselineRecord ? String(baselineRecord.name) : null,
      matchesLatest: hasApplicationTables && inventoriesMatch(inventoryFromSchemaSql(schemaSql), live),
      matchesBaseline: hasApplicationTables && inventoriesMatch(inventoryFromSchemaSql(phaseOneSql), live),
      migrations,
    });

    if (plan.action === "reject") throw new Error(plan.reason);
    if (plan.action === "initialize") {
      const recorded = migrations.map((migration) => `INSERT INTO schema_migrations (version, name, applied_at) VALUES (${migration.version}, ${sqlString(migration.name)}, ${Date.now()});`).join("\n");
      executeFile(databaseName, `${schemaSql.trim()}\n${baselineSql()}${recorded}`, resolved.configPath);
      console.log(`已将 schema.sql 导入远程 D1：${databaseName}`);
      return;
    }
    if (plan.stamp.length) {
      executeFile(databaseName, stampSql(plan.stamp), resolved.configPath);
      console.log(`已记录数据库版本：${plan.stamp.map((stamp) => stamp.name).join("、")}`);
    }
    if (!plan.execute.length && !plan.stamp.length) console.log(`远程 D1 已是最新版本：${databaseName}`);
    for (const migration of plan.execute) {
      executeFile(databaseName, migrationSql(migration), resolved.configPath);
      console.log(`已应用 ${migration.name}`);
    }
  } finally {
    resolved.cleanup();
  }
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isDirectRun) {
  try {
    applyRemoteD1Schema();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
