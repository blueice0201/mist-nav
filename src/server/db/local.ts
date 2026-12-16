import Database from "better-sqlite3";
import type { DatabaseAdapter } from "./types";

export class LocalDatabaseAdapter implements DatabaseAdapter {
  constructor(private readonly sqlite: Database.Database) {}

  async query<T extends Record<string, unknown>>(sql: string, params: readonly unknown[] = []) {
    return this.sqlite.prepare(sql).all(...params) as T[];
  }

  async first<T extends Record<string, unknown>>(sql: string, params: readonly unknown[] = []) {
    return (this.sqlite.prepare(sql).get(...params) as T | undefined) ?? null;
  }

  async execute(sql: string, params: readonly unknown[] = []) {
    const result = this.sqlite.prepare(sql).run(...params);
    return { changes: result.changes, lastInsertRowid: result.lastInsertRowid };
  }

  async transaction<T>(action: (database: DatabaseAdapter) => Promise<T>): Promise<T> {
    // The adapter contract is async, while better-sqlite3 transactions are
    // synchronous. Repositories that need atomic local writes should use the
    // existing Drizzle transaction until they are fully migrated to an async
    // transaction callback; this fallback preserves the common contract.
    return action(this);
  }

  async close() {
    this.sqlite.close();
  }
}

export async function createLocalDatabase(filename: string) {
  const { mkdir } = await import("node:fs/promises");
  const { dirname } = await import("node:path");
  await mkdir(dirname(filename), { recursive: true, mode: 0o700 });
  const betterSqlite3 = await import("better-sqlite3");
  const sqlite = new betterSqlite3.default(filename);
  sqlite.pragma("busy_timeout = 5000");
  sqlite.pragma("foreign_keys = ON");
  return new LocalDatabaseAdapter(sqlite);
}


