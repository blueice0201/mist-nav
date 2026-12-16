import Database from "better-sqlite3";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveMigrationDirectory, upgradeSqliteDatabase } from "../src/server/schema-migrations.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const filename = resolve(process.argv[2] || process.env.DATABASE_PATH || "data/mist.db");
const migrationDirectory = resolve(process.argv[3] || resolveMigrationDirectory() || resolve(root, "migrations"));

if (!existsSync(dirname(filename))) mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });

const sqlite = new Database(filename);
try {
  sqlite.pragma("busy_timeout = 5000");
  sqlite.pragma("foreign_keys = ON");
  const result = sqlite.transaction(() => upgradeSqliteDatabase(sqlite, migrationDirectory, (database) => {
    database.exec(readFileSync(resolve(migrationDirectory, "schema.sql"), "utf8"));
  }))();
  for (const name of result.executed) console.log(`已应用 ${name}`);
  if (!result.executed.length) console.log(result.stamped.length ? "数据库结构已是当前版本" : "数据库已是最新版本");
  const current = sqlite.prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version").all();
  console.log(JSON.stringify({ database: filename, migrations: current }, null, 2));
} finally {
  sqlite.close();
}
