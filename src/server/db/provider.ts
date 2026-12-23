import { configuredValue, deployTarget, requiredBinding } from "../runtime";
import { D1DatabaseAdapter } from "./d1";
import type { DatabaseAdapter, D1DatabaseLike } from "./types";

export type DatabaseBindings = { DB?: D1DatabaseLike } & Record<string, unknown>;
const state = globalThis as typeof globalThis & {
  mistDatabaseAdapter?: DatabaseAdapter;
  mistDatabaseBindings?: DatabaseBindings;
  mistDatabaseSource?: unknown;
};

export function configureDatabaseBindings(bindings: DatabaseBindings) {
  state.mistDatabaseBindings = bindings;
  state.mistDatabaseAdapter = undefined;
  state.mistDatabaseSource = undefined;
}

export async function getDatabase(bindings?: DatabaseBindings): Promise<DatabaseAdapter> {
  if (bindings) configureDatabaseBindings(bindings);
  if (deployTarget() === "cloudflare" || configuredValue("DATABASE_DRIVER") === "d1") {
    const db = requiredBinding<D1DatabaseLike>(state.mistDatabaseBindings, "DB");
    if (state.mistDatabaseAdapter && state.mistDatabaseSource === db) return state.mistDatabaseAdapter;
    state.mistDatabaseAdapter = new D1DatabaseAdapter(db);
    state.mistDatabaseSource = db;
    return state.mistDatabaseAdapter;
  }

  // Keep better-sqlite3 out of the Worker module graph. Reuse the validated
  // Drizzle connection used by the legacy Node code during the migration.
  const [{ LocalDatabaseAdapter }, { db }] = await Promise.all([import("./local"), import("../db")]);
  const sqlite = db().$client;
  if (state.mistDatabaseAdapter && state.mistDatabaseSource === sqlite) return state.mistDatabaseAdapter;
  state.mistDatabaseAdapter = new LocalDatabaseAdapter(sqlite);
  state.mistDatabaseSource = sqlite;
  return state.mistDatabaseAdapter;
}
