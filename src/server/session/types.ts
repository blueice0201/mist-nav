export type SessionRecord = {
  token: string;
  userId: number;
  encryptedKey: string;
  lastSeen: number;
  expiresAt: number;
  pendingTwoFactor?: { encrypted: string; expiresAt: number };
  unlockedNotes?: string;
  createdAt: number;
};

export type CreateSessionInput = Omit<SessionRecord, "token">;

export interface SessionStore {
  create(input: CreateSessionInput): Promise<string>;
  get(token: string): Promise<SessionRecord | null>;
  touch(token: string, lastSeen?: number): Promise<void>;
  update(token: string, changes: { encryptedKey?: string; lastSeen?: number; expiresAt?: number; pendingTwoFactor?: SessionRecord["pendingTwoFactor"] | null; unlockedNotes?: SessionRecord["unlockedNotes"] | null }): Promise<void>;
  delete(token: string): Promise<void>;
  deleteByUser(userId: number): Promise<void>;
  prune(now?: number): Promise<void>;
}
