import type { DatabaseAdapter } from "../db/types";

export type EmailVerificationRecord = {
  id: string;
  userId?: number;
  email: string;
  previousEmail: string;
  codeHash: string;
  salt: string;
  challenge?: string;
  expiresAt: number;
  retryAt: number;
  attempts: number;
  createdAt: number;
};

export type CreateEmailVerificationInput = Omit<EmailVerificationRecord, "id"> & { id?: string };

export interface EmailVerificationStore {
  create(input: CreateEmailVerificationInput): Promise<EmailVerificationRecord>;
  get(id: string): Promise<EmailVerificationRecord | null>;
  update(id: string, changes: Partial<Pick<EmailVerificationRecord, "codeHash" | "expiresAt" | "retryAt" | "attempts" | "challenge">>): Promise<void>;
  delete(id: string): Promise<void>;
  deleteByUser(userId: number): Promise<void>;
  prune(now?: number): Promise<void>;
}

export function emailVerificationIdForUser(userId: number) {
  return `user:${userId}`;
}

export function emailVerificationIdForRegistration(email: string) {
  return `registration:${email.toLowerCase()}`;
}

export function createEmailVerificationStore(database: DatabaseAdapter): EmailVerificationStore {
  return new DatabaseEmailVerificationStore(database);
}

export class DatabaseEmailVerificationStore implements EmailVerificationStore {
  constructor(private readonly database: DatabaseAdapter) {}

  async create(input: CreateEmailVerificationInput) {
    const record: EmailVerificationRecord = { ...input, id: input.id ?? crypto.randomUUID() };
    await this.database.execute(
      `INSERT INTO email_verifications
        (id, user_id, email, previous_email, code_hash, salt, challenge, expires_at, retry_at, attempts, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
        user_id = excluded.user_id, email = excluded.email, previous_email = excluded.previous_email,
        code_hash = excluded.code_hash, salt = excluded.salt, challenge = excluded.challenge,
        expires_at = excluded.expires_at, retry_at = excluded.retry_at, attempts = excluded.attempts,
        created_at = excluded.created_at`,
      [record.id, record.userId ?? null, record.email, record.previousEmail, record.codeHash, record.salt, record.challenge ?? null, record.expiresAt, record.retryAt, record.attempts, record.createdAt],
    );
    return record;
  }

  async get(id: string) {
    const row = await this.database.first("SELECT id, user_id, email, previous_email, code_hash, salt, challenge, expires_at, retry_at, attempts, created_at FROM email_verifications WHERE id = ?", [id]);
    return row ? decode(row) : null;
  }

  async update(id: string, changes: Partial<Pick<EmailVerificationRecord, "codeHash" | "expiresAt" | "retryAt" | "attempts" | "challenge">>) {
    const fields: string[] = [];
    const params: unknown[] = [];
    const mapping = { codeHash: "code_hash", expiresAt: "expires_at", retryAt: "retry_at", attempts: "attempts", challenge: "challenge" } as const;
    for (const [key, column] of Object.entries(mapping) as [keyof typeof mapping, string][]) {
      if (changes[key] !== undefined) { fields.push(`${column} = ?`); params.push(changes[key]); }
    }
    if (!fields.length) return;
    params.push(id);
    await this.database.execute(`UPDATE email_verifications SET ${fields.join(", ")} WHERE id = ?`, params);
  }

  async delete(id: string) {
    await this.database.execute("DELETE FROM email_verifications WHERE id = ?", [id]);
  }

  async deleteByUser(userId: number) {
    await this.database.execute("DELETE FROM email_verifications WHERE user_id = ?", [userId]);
  }

  async prune(now = Date.now()) {
    await this.database.execute("DELETE FROM email_verifications WHERE expires_at <= ?", [now]);
  }
}

function decode(row: Record<string, unknown>): EmailVerificationRecord {
  return {
    id: String(row.id),
    userId: row.user_id == null ? undefined : Number(row.user_id),
    email: String(row.email),
    previousEmail: String(row.previous_email ?? ""),
    codeHash: String(row.code_hash),
    salt: String(row.salt),
    challenge: row.challenge == null ? undefined : String(row.challenge),
    expiresAt: Number(row.expires_at),
    retryAt: Number(row.retry_at),
    attempts: Number(row.attempts),
    createdAt: Number(row.created_at),
  };
}
