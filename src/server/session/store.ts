import { configuredValue, deployTarget } from "../runtime";
import { getDatabase, type DatabaseBindings } from "../db/provider";
import { DatabaseSessionStore } from "./database";
import type { SessionStore } from "./types";

const state = globalThis as typeof globalThis & { mistSessionStore?: SessionStore; mistSessionStoreSource?: unknown };

export async function getSessionStore(bindings?: DatabaseBindings): Promise<SessionStore> {
  const database = await getDatabase(bindings);
  if (state.mistSessionStore && state.mistSessionStoreSource === database) return state.mistSessionStore;
  state.mistSessionStore = new DatabaseSessionStore(database);
  state.mistSessionStoreSource = database;
  return state.mistSessionStore;
}

export function sessionDriver() {
  return deployTarget() === "cloudflare" ? "d1" : configuredValue("SESSION_DRIVER") || "sqlite";
}
