import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalObjectStorage } from "../src/server/storage/local";
import { KVObjectStorage, type KVNamespaceLike } from "../src/server/storage/kv";
import { storageKey } from "../src/server/storage/types";
import { CloudflareKeyProvider } from "../src/server/keys/cloudflare";
import type { DatabaseAdapter } from "../src/server/db/types";
import { getSiteSettingsAsync } from "../src/server/site-settings";
import { getPublicVaultAsync, getVaultAsync } from "../src/server/repository";
import { getUserAsync, initializedAsync } from "../src/server/auth";
import { DatabaseSessionStore } from "../src/server/session/database";
import { wrapSessionKey, unwrapSessionKey } from "../src/server/session/crypto";
import { DatabaseEmailVerificationStore } from "../src/server/email-verification/types";

function streamToBytes(stream: ReadableStream<Uint8Array>) {
  return new Response(stream).arrayBuffer().then((value) => new Uint8Array(value));
}

class StubDatabaseAdapter implements DatabaseAdapter {
  constructor(
    private readonly queryRows: (sql: string, params: readonly unknown[]) => unknown[] = () => [],
    private readonly firstRow: (sql: string, params: readonly unknown[]) => unknown | null = () => null,
  ) {}

  async query<T extends Record<string, unknown>>(sql: string, params: readonly unknown[] = []) {
    return this.queryRows(sql, params) as T[];
  }

  async first<T extends Record<string, unknown>>(sql: string, params: readonly unknown[] = []) {
    return this.firstRow(sql, params) as T | null;
  }

  async execute() {
    return { changes: 1, lastInsertRowid: 1 };
  }

  async transaction<T>(action: (database: DatabaseAdapter) => Promise<T>): Promise<T> {
    return action(this);
  }
}

class MemorySessionAdapter implements DatabaseAdapter {
  private readonly rows = new Map<string, Record<string, unknown>>();

  async query<T extends Record<string, unknown>>() { return [] as T[]; }

  async first<T extends Record<string, unknown>>(sql: string, params: readonly unknown[] = []) {
    if (!sql.includes("FROM sessions WHERE id")) return null;
    return (this.rows.get(String(params[0])) ?? null) as T | null;
  }

  async execute(sql: string, params: readonly unknown[] = []) {
    if (sql.startsWith("INSERT INTO sessions")) {
      const [id, userId, encryptedKey, lastSeen, expiresAt, pendingTwoFactor, createdAt] = params;
      this.rows.set(String(id), { user_id: userId, encrypted_key: encryptedKey, last_seen: lastSeen, expires_at: expiresAt, pending_two_factor: pendingTwoFactor, created_at: createdAt });
      return { changes: 1 };
    }
    if (sql.startsWith("UPDATE sessions SET last_seen")) {
      const [lastSeen, id] = params; const row = this.rows.get(String(id));
      if (row) row.last_seen = lastSeen;
      return { changes: row ? 1 : 0 };
    }
    if (sql.startsWith("DELETE FROM sessions WHERE id")) return { changes: this.rows.delete(String(params[0])) ? 1 : 0 };
    if (sql.startsWith("DELETE FROM sessions WHERE user_id")) {
      let changes = 0; for (const [id, row] of this.rows) if (row.user_id === params[0]) { this.rows.delete(id); changes++; }
      return { changes };
    }
    if (sql.startsWith("DELETE FROM sessions WHERE expires_at")) {
      let changes = 0; for (const [id, row] of this.rows) if (Number(row.expires_at) <= Number(params[0])) { this.rows.delete(id); changes++; }
      return { changes };
    }
    return { changes: 0 };
  }

  async transaction<T>(action: (database: DatabaseAdapter) => Promise<T>): Promise<T> { return action(this); }
}

test("local object storage writes, reads ranges, and deletes safely", async () => {
  const root = await mkdtemp(join(tmpdir(), "mist-storage-"));
  try {
    const storage = new LocalObjectStorage(root);
    await storage.put({ key: "users/1/notes/2/file", body: new TextEncoder().encode("abcdef"), contentType: "text/plain" });
    assert.deepEqual(Array.from(await streamToBytes((await storage.get("users/1/notes/2/file", { start: 1, end: 3 }))!.body)), [98, 99, 100]);
    assert.equal((await storage.head("users/1/notes/2/file"))?.size, 6);
    await storage.delete("users/1/notes/2/file");
    assert.equal(await storage.head("users/1/notes/2/file"), null);
    assert.throws(() => storageKey("../escape"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("KV object storage maps object metadata, ranges, and deletes", async () => {
  const data = new Uint8Array([1, 2, 3, 4]);
  const values = new Map<string, Uint8Array>();
  const metadata = new Map<string, unknown>();
  const namespace: KVNamespaceLike = {
    async put(key, value, options) {
      values.set(key, value instanceof Uint8Array ? value : new Uint8Array(await new Response(value as BodyInit).arrayBuffer()));
      if (options?.metadata) metadata.set(key, options.metadata);
    },
    async get(key, options) {
      const value = values.get(key);
      if (!value) return null;
      if (options?.type === "text") return new TextDecoder().decode(value);
      if (options?.type === "stream") return new Response(value as unknown as BodyInit).body!;
      return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
    },
    async getWithMetadata<T>(key: string, options?: { type?: "text" | "json" | "arrayBuffer" | "stream" }) {
      return { value: await this.get(key, options), metadata: (metadata.get(key) ?? null) as T | null };
    },
    async delete(key) { values.delete(key); metadata.delete(key); },
  };
  const storage = new KVObjectStorage(namespace);
  await storage.put({ key: "a/b", body: data, contentType: "application/octet-stream" });
  assert.deepEqual(Array.from(await streamToBytes((await storage.get("a/b", { start: 1, end: 2 }))!.body)), [2, 3]);
  assert.equal((await storage.head("a/b"))?.size, 4);
  assert.deepEqual(Array.from(await streamToBytes((await storage.get("a/b"))!.body)), [1, 2, 3, 4]);
  await storage.delete("a/b");
  assert.equal(await storage.head("a/b"), null);
});

test("Cloudflare key provider accepts hex and raw 32-byte secrets", async () => {
  const hex = "ab".repeat(32);
  const provider = new CloudflareKeyProvider({ PASSWORD_RESET_KEY: hex, SESSION_WRAP_KEY: "x".repeat(32) });
  assert.equal((await provider.getPasswordResetKey()).length, 32);
  assert.equal((await provider.getSessionWrapKey()).length, 32);
});





test("async read repositories use the adapter and normalize persisted values", async () => {
  const adapter = new StubDatabaseAdapter(
    (sql) => {
      if (sql.includes("FROM sites WHERE is_public")) return [{
        id: 7, name: "Public", description: "desc", links: '["https://example.com"]', tags: '["one"]',
        is_public: 1, weigh: 2, created_at: 10, updated_at: 11, status: 1, checked_at: null,
      }];
      if (sql.includes("FROM categories")) return [{ id: 3, name: "Broken icon", icon: "unknown", parent_id: null, weigh: 0, user_id: 1 }];
      if (sql.includes("FROM sites WHERE user_id")) return [{
        id: 8, name: "Private", description: "desc", category_id: 3, credential_id: null,
        links: '["https://example.com"]', tags: "[]", is_public: 0, archived_at: null, has_totp: 0,
        pinned: 0, created_at: 10, updated_at: 11, click_count: 0, last_clicked_at: null,
        status: 0, checked_at: null, check_error: "", weigh: 1, user_id: 1,
      }];
      if (sql.includes("FROM credentials")) return [{ id: 9, title: "Credential", username: "user", has_password: 1, updated_at: 12 }];
      return [];
    },
    (sql) => {
      if (sql.includes("FROM settings")) return { value: JSON.stringify({ title: "Adapter site", icon: "", registration: "", registrationOpen: true }) };
      if (sql.includes("FROM users")) return { certificate_access: "disabled" };
      return null;
    },
  );
  const settings = await getSiteSettingsAsync(adapter);
  assert.equal(settings.title, "Adapter site");
  const publicVault = await getPublicVaultAsync(adapter);
  assert.equal(publicVault.sites[0]?.links[0], "https://example.com");
  const vault = await getVaultAsync(1, adapter);
  assert.equal(vault.categories[0]?.icon, "folder");
  assert.equal(vault.sites[0]?.isPublic, false);
  assert.equal(vault.credentials[0]?.hasPassword, true);
});

test("async auth reads map adapter rows without loading the synchronous database", async () => {
  const adapter = new StubDatabaseAdapter(() => [], (sql) => {
    if (sql.includes("SELECT id FROM users LIMIT 1")) return { id: 1 };
    if (sql.includes("FROM users WHERE id")) return {
      id: 1, username: "admin", email: "admin@example.com", status: 1, storageQuotaMb: 100,
      storageUsedBytes: 0, salt: "salt", verifier: "verifier", passwordResetKey: "", role: "admin",
      certificateAccess: "enabled", notesAccess: "disabled", siteQuickJump: 1, spaceName: "Space",
      spaceIcon: "", spaceDescription: "Description", authRef: "auth", totpSecret: null, totpLastStep: -1,
      recoveryCodes: '["code"]', failures: 0, lockedUntil: 0, createdAt: 1,
    };
    return null;
  });
  assert.equal(await initializedAsync(adapter), true);
  const user = await getUserAsync(1, adapter);
  assert.equal(user?.username, "admin");
  assert.deepEqual(user?.recoveryCodes, ["code"]);
  assert.equal(user?.siteQuickJump, true);
});


test("session keys round-trip through the configured wrapping key and bind to users", async () => {
  const provider = new CloudflareKeyProvider({ PASSWORD_RESET_KEY: "01".repeat(32), SESSION_WRAP_KEY: "02".repeat(32) });
  const key = Buffer.alloc(32, 7);
  const encrypted = await wrapSessionKey(1, key, provider);
  assert.deepEqual(await unwrapSessionKey(1, encrypted, provider), key);
  await assert.rejects(unwrapSessionKey(2, encrypted, provider), /会话密钥无效/);
  key.fill(0);
});

test("database session store persists, touches, and prunes sessions", async () => {
  const store = new DatabaseSessionStore(new MemorySessionAdapter());
  const token = await store.create({ userId: 1, encryptedKey: "wrapped", lastSeen: 10, expiresAt: 20, pendingTwoFactor: { encrypted: "pending", expiresAt: 15 }, createdAt: 1 });
  assert.deepEqual(await store.get(token), { token, userId: 1, encryptedKey: "wrapped", lastSeen: 10, expiresAt: 20, pendingTwoFactor: { encrypted: "pending", expiresAt: 15 }, createdAt: 1 });
  await store.touch(token, 12);
  assert.equal((await store.get(token))?.lastSeen, 12);
  await store.prune(20);
  assert.equal(await store.get(token), null);
});


class MemoryEmailVerificationAdapter implements DatabaseAdapter {
  private readonly rows = new Map<string, Record<string, unknown>>();

  async query<T extends Record<string, unknown>>() { return [] as T[]; }

  async first<T extends Record<string, unknown>>(sql: string, params: readonly unknown[] = []) {
    if (!sql.includes("FROM email_verifications WHERE id")) return null;
    return (this.rows.get(String(params[0])) ?? null) as T | null;
  }

  async execute(sql: string, params: readonly unknown[]) {
    if (sql.startsWith("INSERT INTO email_verifications")) {
      const [id, userId, email, previousEmail, codeHash, salt, challenge, expiresAt, retryAt, attempts, createdAt] = params;
      this.rows.set(String(id), { id, user_id: userId, email, previous_email: previousEmail, code_hash: codeHash, salt, challenge, expires_at: expiresAt, retry_at: retryAt, attempts, created_at: createdAt });
      return { changes: 1 };
    }
    if (sql.startsWith("UPDATE email_verifications SET")) {
      const id = String(params.at(-1));
      const row = this.rows.get(id);
      if (!row) return { changes: 0 };
      const assignments = sql.slice("UPDATE email_verifications SET ".length).split(" WHERE id = ?")[0].split(", ");
      assignments.forEach((assignment, index) => { row[assignment.split(" = ")[0]] = params[index]; });
      return { changes: 1 };
    }
    if (sql.startsWith("DELETE FROM email_verifications WHERE id")) return { changes: this.rows.delete(String(params[0])) ? 1 : 0 };
    if (sql.startsWith("DELETE FROM email_verifications WHERE user_id")) {
      let changes = 0;
      for (const [id, row] of this.rows) if (row.user_id === params[0]) { this.rows.delete(id); changes++; }
      return { changes };
    }
    if (sql.startsWith("DELETE FROM email_verifications WHERE expires_at")) {
      let changes = 0;
      for (const [id, row] of this.rows) if (Number(row.expires_at) <= Number(params[0])) { this.rows.delete(id); changes++; }
      return { changes };
    }
    return { changes: 0 };
  }

  async transaction<T>(action: (database: DatabaseAdapter) => Promise<T>): Promise<T> { return action(this); }
}

test("database email verification store persists, updates, and prunes codes", async () => {
  const store = new DatabaseEmailVerificationStore(new MemoryEmailVerificationAdapter());
  await store.create({ id: "user:1", userId: 1, email: "new@example.com", previousEmail: "old@example.com", codeHash: "hash", salt: "salt", challenge: "challenge", expiresAt: 100, retryAt: 50, attempts: 0, createdAt: 1 });
  assert.deepEqual(await store.get("user:1"), { id: "user:1", userId: 1, email: "new@example.com", previousEmail: "old@example.com", codeHash: "hash", salt: "salt", challenge: "challenge", expiresAt: 100, retryAt: 50, attempts: 0, createdAt: 1 });
  await store.update("user:1", { attempts: 2, codeHash: "new-hash" });
  assert.equal((await store.get("user:1"))?.attempts, 2);
  assert.equal((await store.get("user:1"))?.codeHash, "new-hash");
  await store.prune(100);
  assert.equal(await store.get("user:1"), null);
});
