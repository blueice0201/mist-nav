import type { DatabaseAdapter, D1DatabaseLike, D1Result } from "./types";

function statement(database: D1DatabaseLike, sql: string, params: readonly unknown[]) {
  const prepared = database.prepare(sql);
  return params.length ? prepared.bind(...params) : prepared;
}

export class D1DatabaseAdapter implements DatabaseAdapter {
  constructor(private readonly database: D1DatabaseLike) {}

  async query<T extends Record<string, unknown>>(sql: string, params: readonly unknown[] = []) {
    const result = await statement(this.database, sql, params).all<T>();
    return result.results ?? [];
  }

  async first<T extends Record<string, unknown>>(sql: string, params: readonly unknown[] = []) {
    return await statement(this.database, sql, params).first<T>();
  }

  async execute(sql: string, params: readonly unknown[] = []) {
    const result = await statement(this.database, sql, params).run() as D1Result<never>;
    return { changes: result.meta?.changes ?? 0, lastInsertRowid: result.meta?.last_row_id };
  }

  async transaction<T>(action: (database: DatabaseAdapter) => Promise<T>): Promise<T> {
    // D1 does not expose a cross-request transaction object. Keep the common
    // async contract and let a future repository use D1 batch() for atomic
    // write groups that need it.
    return action(this);
  }
}

