import { cloudflareEnv } from "./context";
import { D1DatabaseAdapter } from "../db/d1";
import type { D1DatabaseLike } from "../db/types";

let cached: { source: unknown; database: D1DatabaseAdapter } | undefined;

export async function cloudflareDatabase() {
  const bindings = await cloudflareEnv();
  const source = bindings?.DB;
  if (!source) throw new Error("缺少 Cloudflare binding: DB");
  if (cached?.source === source) return cached.database;
  const database = new D1DatabaseAdapter(source as D1DatabaseLike);
  cached = { source, database };
  return database;
}

export function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return fallback;
  try { return JSON.parse(value) as T; } catch { return fallback; }
}

export function listValue(value: unknown) {
  return parseJson<unknown[]>(value, []).filter((item): item is string => typeof item === "string");
}


