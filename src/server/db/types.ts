/**
 * Small, runtime-neutral SQL interface shared by the Node and Workers adapters.
 * Business code can adopt this interface without importing better-sqlite3 or
 * Cloudflare's worker-specific types.
 */
export interface DatabaseAdapter {
  query<T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  first<T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T | null>;
  execute(sql: string, params?: readonly unknown[]): Promise<{ changes: number; lastInsertRowid?: number | bigint }>;
  transaction<T>(action: (database: DatabaseAdapter) => Promise<T>): Promise<T>;
  close?(): Promise<void>;
}

export type D1Result<T> = { results?: T[]; success?: boolean; meta?: { changes?: number; last_row_id?: number } };

export interface D1DatabaseLike {
  prepare(sql: string): {
    bind(...params: unknown[]): {
      all<T extends Record<string, unknown>>(): Promise<D1Result<T>>;
      first<T extends Record<string, unknown>>(): Promise<T | null>;
      run(): Promise<D1Result<never>>;
    };
    all<T extends Record<string, unknown>>(): Promise<D1Result<T>>;
    first<T extends Record<string, unknown>>(): Promise<T | null>;
    run(): Promise<D1Result<never>>;
  };
  batch<T = unknown>(statements: unknown[]): Promise<T[]>;
}
