import type { DatabaseAdapter } from "../db/types";
import type { CreateSessionInput, SessionRecord, SessionStore } from "./types";

async function tokenId(token: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
}

function decode(row: Record<string, unknown>, token: string): SessionRecord {
  const record: SessionRecord = {
    token,
    userId: Number(row.user_id),
    encryptedKey: String(row.encrypted_key),
    lastSeen: Number(row.last_seen),
    expiresAt: Number(row.expires_at),
    pendingTwoFactor: row.pending_two_factor ? JSON.parse(String(row.pending_two_factor)) : undefined,
    createdAt: Number(row.created_at),
  };
  if (row.unlocked_notes) record.unlockedNotes = String(row.unlocked_notes);
  return record;
}

export class DatabaseSessionStore implements SessionStore {
  constructor(private readonly database: DatabaseAdapter) {}

  async create(input: CreateSessionInput) {
    const token = crypto.randomUUID();
    const id = await tokenId(token);
    await this.database.execute(
      "INSERT INTO sessions (id, user_id, encrypted_key, last_seen, expires_at, pending_two_factor, created_at, unlocked_notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [id, input.userId, input.encryptedKey, input.lastSeen, input.expiresAt, input.pendingTwoFactor ? JSON.stringify(input.pendingTwoFactor) : null, input.createdAt, input.unlockedNotes ?? null],
    );
    return token;
  }

  async get(token: string) {
    const row = await this.database.first("SELECT user_id, encrypted_key, last_seen, expires_at, pending_two_factor, unlocked_notes, created_at FROM sessions WHERE id = ?", [await tokenId(token)]);
    return row ? decode(row, token) : null;
  }

  async touch(token: string, lastSeen = Date.now()) {
    await this.database.execute("UPDATE sessions SET last_seen = ? WHERE id = ?", [lastSeen, await tokenId(token)]);
  }

  async update(token: string, changes: { encryptedKey?: string; lastSeen?: number; expiresAt?: number; pendingTwoFactor?: SessionRecord["pendingTwoFactor"] | null; unlockedNotes?: SessionRecord["unlockedNotes"] | null }) {
    const fields: string[] = [];
    const params: unknown[] = [];
    if (changes.encryptedKey !== undefined) { fields.push("encrypted_key = ?"); params.push(changes.encryptedKey); }
    if (changes.lastSeen !== undefined) { fields.push("last_seen = ?"); params.push(changes.lastSeen); }
    if (changes.expiresAt !== undefined) { fields.push("expires_at = ?"); params.push(changes.expiresAt); }
    if ("pendingTwoFactor" in changes) { fields.push("pending_two_factor = ?"); params.push(changes.pendingTwoFactor ? JSON.stringify(changes.pendingTwoFactor) : null); }
    if ("unlockedNotes" in changes) { fields.push("unlocked_notes = ?"); params.push(changes.unlockedNotes ?? null); }
    if (!fields.length) return;
    params.push(await tokenId(token));
    await this.database.execute(`UPDATE sessions SET ${fields.join(", ")} WHERE id = ?`, params);
  }

  async delete(token: string) {
    await this.database.execute("DELETE FROM sessions WHERE id = ?", [await tokenId(token)]);
  }

  async deleteByUser(userId: number) {
    await this.database.execute("DELETE FROM sessions WHERE user_id = ?", [userId]);
  }

  async prune(now = Date.now()) {
    await this.database.execute("DELETE FROM sessions WHERE expires_at <= ?", [now]);
  }
}

