import type Database from "better-sqlite3";

const siteTagsColumn = `tags TEXT NOT NULL DEFAULT '[]' CHECK (
  CASE WHEN json_valid(tags) THEN json_type(tags) = 'array' AND json_array_length(tags) <= 5 ELSE 0 END
)`;

const notesAccessColumn = `notes_access TEXT NOT NULL DEFAULT 'disabled' CHECK(notes_access IN ('disabled', 'enabled'))`;

const notePinnedColumn = "pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0, 1))";
const noteArchivedColumn = "archived_at INTEGER CHECK(archived_at IS NULL OR pinned = 0)";
const noteAccessPasswordColumn = "access_password TEXT";
const notesTimelineIndex = `CREATE INDEX notes_owner_timeline
  ON notes(user_id, (archived_at IS NOT NULL), pinned DESC, updated_at DESC, id DESC)`;

const memoRule = { table: "memos", columns: "user_id, text, synced", bytes: (row: string) => `CASE WHEN ${row}.synced = 1 THEN length(CAST(${row}.text AS BLOB)) ELSE 0 END` };
const attachmentRule = { table: "attachments", columns: "user_id, size, scope", bytes: (row: string) => `CASE WHEN ${row}.scope IN ('memo', 'note') THEN ${row}.size ELSE 0 END` };
const noteRule = { table: "notes", columns: "user_id, body", bytes: (row: string) => `length(CAST(${row}.body AS BLOB))` };
const storageTriggerNames = [memoRule, attachmentRule, noteRule].flatMap(({ table }) => ["insert", "update", "delete"].map((event) => `${table}_storage_usage_${event}`));

const ownerOperations = ["INSERT", "UPDATE"];
export const requiredDatabaseTriggers = [
  ...storageTriggerNames,
  "note_link_visitors_count_insert", "note_link_visitors_count_update",
  ...ownerOperations.flatMap((operation) => ["sites_pin_limit", "categories_parent", "sites_owner"].map((prefix) => `${prefix}_${operation.toLowerCase()}`)),
];

// Shared by the server and the offline JSON restore command. Run in a transaction
// with foreign keys enabled, and only against an empty database.
export function createDatabaseSchema(sqlite: Database.Database, { maxPinnedSites, defaultQuotaMb, maxQuotaMb }: {
  maxPinnedSites: number; defaultQuotaMb: number; maxQuotaMb: number;
}) {
  sqlite.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, email TEXT NOT NULL DEFAULT '',
      salt TEXT NOT NULL, verifier TEXT NOT NULL, password_reset_key TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL CHECK(role IN ('admin', 'user')), status INTEGER NOT NULL DEFAULT 1 CHECK(status IN (0, 1)),
      space_name TEXT NOT NULL, space_icon TEXT NOT NULL, space_description TEXT NOT NULL, auth_ref TEXT NOT NULL,
      failures INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
      totp_secret TEXT, totp_last_step INTEGER NOT NULL DEFAULT -1, recovery_codes TEXT NOT NULL DEFAULT '[]',
      certificate_access TEXT NOT NULL DEFAULT 'disabled' CHECK(certificate_access IN ('disabled', 'enabled')),
      ${notesAccessColumn},
      site_quick_jump INTEGER NOT NULL DEFAULT 0 CHECK(site_quick_jump IN (0, 1)),
      storage_quota_mb INTEGER NOT NULL DEFAULT ${defaultQuotaMb}
        CHECK(typeof(storage_quota_mb) = 'integer' AND storage_quota_mb BETWEEN 0 AND ${maxQuotaMb}),
      storage_used_bytes INTEGER NOT NULL DEFAULT 0 CHECK(typeof(storage_used_bytes) = 'integer' AND storage_used_bytes >= 0)
    );
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      encrypted_key TEXT NOT NULL,
      last_seen INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      pending_two_factor TEXT,
      unlocked_notes TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX sessions_user_id ON sessions(user_id);
    CREATE INDEX sessions_expires_at ON sessions(expires_at);
    CREATE TABLE email_verifications (
      id TEXT PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      previous_email TEXT NOT NULL DEFAULT '',
      code_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      challenge TEXT,
      expires_at INTEGER NOT NULL,
      retry_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX email_verifications_user_id ON email_verifications(user_id);
    CREATE INDEX email_verifications_email ON email_verifications(email);
    CREATE TABLE categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, icon TEXT NOT NULL DEFAULT 'folder',
      parent_id INTEGER REFERENCES categories(id) ON DELETE SET NULL, weigh INTEGER NOT NULL DEFAULT 0,
      user_id INTEGER NOT NULL REFERENCES users(id)
    );
    CREATE TABLE credentials (
      id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, username TEXT NOT NULL, encrypted TEXT NOT NULL,
      crypto_ref TEXT NOT NULL, has_password INTEGER NOT NULL, updated_at INTEGER NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id)
    );
    CREATE TABLE sites (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT NOT NULL,
      category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      credential_id INTEGER REFERENCES credentials(id) ON DELETE SET NULL,
      links TEXT NOT NULL, pinned INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id), click_count INTEGER NOT NULL DEFAULT 0, last_clicked_at INTEGER,
      weigh INTEGER NOT NULL DEFAULT 0, status INTEGER NOT NULL DEFAULT 0 CHECK(status IN (0, 1)),
      checked_at INTEGER, check_error TEXT NOT NULL DEFAULT '', totp_secret TEXT, totp_ref TEXT NOT NULL DEFAULT '',
      has_totp INTEGER NOT NULL DEFAULT 0, login_username TEXT NOT NULL DEFAULT '', login_encrypted TEXT,
      login_ref TEXT NOT NULL DEFAULT '', has_login_password INTEGER NOT NULL DEFAULT 0,
      is_public INTEGER NOT NULL DEFAULT 0 CHECK(is_public IN (0, 1)), archived_at INTEGER, access_password TEXT,
      ${siteTagsColumn},
      monitor INTEGER NOT NULL DEFAULT 0 CHECK(monitor IN (0, 1))
    );
    CREATE TABLE site_clicks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, link_label TEXT NOT NULL, url TEXT NOT NULL, clicked_at INTEGER NOT NULL
    );
    CREATE TABLE certificates (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id),
      name TEXT NOT NULL, url TEXT NOT NULL, notify_email TEXT NOT NULL,
      status INTEGER NOT NULL DEFAULT 0 CHECK(status IN (0, 1, 2)), issuer TEXT NOT NULL DEFAULT '',
      valid_from INTEGER, expires_at INTEGER, fingerprint TEXT NOT NULL DEFAULT '',
      checked_at INTEGER, check_error TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE certificate_notifications (
      key TEXT PRIMARY KEY, certificate_id INTEGER NOT NULL REFERENCES certificates(id) ON DELETE CASCADE, sent_at INTEGER NOT NULL
    );
    CREATE TABLE monitor_locks (name TEXT PRIMARY KEY, token TEXT NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE memos (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      text TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 0, synced INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX certificates_owner ON certificates(user_id);
    CREATE INDEX sites_category ON sites(category_id);
    CREATE INDEX sites_credential ON sites(credential_id);
    CREATE INDEX sites_owner ON sites(user_id);
    CREATE INDEX sites_public_weigh ON sites(is_public, weigh DESC);
    CREATE INDEX site_clicks_site_time ON site_clicks(site_id, clicked_at DESC, id DESC);
    CREATE INDEX categories_owner ON categories(user_id);
    CREATE INDEX categories_parent_weigh ON categories(user_id, parent_id, weigh DESC);
    CREATE INDEX sites_owner_weigh ON sites(user_id, weigh DESC);
    CREATE INDEX sites_owner_pinned ON sites(user_id, pinned);
    CREATE INDEX credentials_owner ON credentials(user_id);
  `);
  for (const operation of ownerOperations) {
    sqlite.exec(`CREATE TRIGGER sites_pin_limit_${operation.toLowerCase()} BEFORE ${operation} ON sites
      WHEN NEW.pinned = 1 AND (SELECT COUNT(*) FROM sites WHERE user_id IS NEW.user_id AND pinned = 1 AND id != NEW.id) >= ${maxPinnedSites}
      BEGIN SELECT RAISE(ABORT, 'Site pin limit exceeded'); END;`);
    sqlite.exec(`CREATE TRIGGER categories_parent_${operation.toLowerCase()} BEFORE ${operation} ON categories
      WHEN NEW.parent_id IS NOT NULL
      BEGIN
        SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM categories WHERE id = NEW.parent_id AND user_id = NEW.user_id)
          THEN RAISE(ABORT, 'Invalid category owner reference') END;
        SELECT CASE WHEN NEW.parent_id = NEW.id OR EXISTS (
          WITH RECURSIVE ancestors(id, parent_id) AS (
            SELECT id, parent_id FROM categories WHERE id = NEW.parent_id
            UNION SELECT c.id, c.parent_id FROM categories c JOIN ancestors a ON c.id = a.parent_id
          ) SELECT 1 FROM ancestors WHERE id = NEW.id
        ) THEN RAISE(ABORT, 'Category cycle') END;
      END;`);
    sqlite.exec(`CREATE TRIGGER sites_owner_${operation.toLowerCase()} BEFORE ${operation} ON sites
      WHEN (NEW.category_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM categories WHERE id = NEW.category_id AND user_id = NEW.user_id))
        OR (NEW.credential_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM credentials WHERE id = NEW.credential_id AND user_id = NEW.user_id))
      BEGIN SELECT RAISE(ABORT, 'Invalid owner reference'); END;`);
  }
  createStorageTriggers(sqlite, [memoRule]);
  createNotesSchema(sqlite);
  createAttachmentsSchema(sqlite);
  sqlite.exec(syncLinksSql);
  sqlite.exec(`
    CREATE TABLE note_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      note_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token TEXT NOT NULL UNIQUE CHECK (length(token) = 6 AND token NOT GLOB '*[^0-9]*'),
      expires_at INTEGER,
      access_password TEXT,
      created_at INTEGER NOT NULL,
      visit_count INTEGER NOT NULL DEFAULT 0,
      visitor_count INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (note_id, user_id) REFERENCES notes(id, user_id) ON DELETE CASCADE
    );
    CREATE INDEX note_links_note_owner ON note_links(note_id, user_id, created_at DESC);
    CREATE INDEX note_links_expiry ON note_links(expires_at);

    CREATE TABLE note_link_visitors (
      link_id INTEGER NOT NULL REFERENCES note_links(id) ON DELETE CASCADE,
      ip TEXT NOT NULL,
      visit_count INTEGER NOT NULL DEFAULT 1,
      first_seen_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      PRIMARY KEY (link_id, ip)
    ) WITHOUT ROWID;

    CREATE INDEX note_link_visitors_recent ON note_link_visitors(link_id, last_seen_at DESC, ip);

    CREATE TRIGGER note_link_visitors_count_insert AFTER INSERT ON note_link_visitors
    BEGIN
      UPDATE note_links SET visit_count = visit_count + NEW.visit_count, visitor_count = visitor_count + 1
      WHERE id = NEW.link_id;
    END;

    CREATE TRIGGER note_link_visitors_count_update AFTER UPDATE OF visit_count ON note_link_visitors
    BEGIN
      UPDATE note_links SET visit_count = visit_count + NEW.visit_count - OLD.visit_count
      WHERE id = NEW.link_id;
    END;
  `);
}

export const syncLinksSql = `
CREATE TABLE sync_links (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_user_id INTEGER NOT NULL DEFAULT 0,
  peer TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('out', 'in')),
  module TEXT NOT NULL CHECK (module IN ('categories', 'sites', 'certificates', 'notes')),
  local_id INTEGER NOT NULL,
  peer_id INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  synced_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, target_user_id, peer, direction, module, local_id)
);
CREATE UNIQUE INDEX sync_links_peer_item ON sync_links (user_id, target_user_id, peer, direction, module, peer_id);
`;

function createAttachmentsSchema(sqlite: Database.Database) {
  sqlite.exec(`
    CREATE TABLE attachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      scope TEXT NOT NULL DEFAULT 'memo', name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL CHECK(size >= 0),
      position INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL, storage_key TEXT, note_id INTEGER,
      CONSTRAINT attachments_note_scope CHECK ((scope = 'note') = (note_id IS NOT NULL)),
      FOREIGN KEY (note_id, user_id) REFERENCES notes(id, user_id) ON DELETE CASCADE
    );
    CREATE INDEX attachments_owner_scope ON attachments(user_id, scope);
    CREATE INDEX attachments_note_order ON attachments(note_id, user_id, position, id) WHERE note_id IS NOT NULL;
  `);
  createStorageTriggers(sqlite, [attachmentRule]);
}

function createNotesSchema(sqlite: Database.Database) {
  sqlite.exec(`
    CREATE TABLE notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      ${notePinnedColumn}, ${noteArchivedColumn}, ${noteAccessPasswordColumn},
      title TEXT NOT NULL DEFAULT '', weigh INTEGER NOT NULL DEFAULT 0,
      UNIQUE (id, user_id)
    );
    ${notesTimelineIndex};
  `);
  createStorageTriggers(sqlite, [noteRule]);
}

function createStorageTriggers(sqlite: Database.Database, rules: (typeof memoRule)[]) {
  for (const { table, columns, bytes } of rules) {
    const oldBytes = `(${bytes("OLD")})`;
    const newBytes = `(${bytes("NEW")})`;
    sqlite.exec(`
      CREATE TRIGGER ${table}_storage_usage_insert AFTER INSERT ON ${table} WHEN ${newBytes} <> 0
      BEGIN
        UPDATE users SET storage_used_bytes = storage_used_bytes + ${newBytes} WHERE id = NEW.user_id;
      END;
      CREATE TRIGGER ${table}_storage_usage_delete AFTER DELETE ON ${table} WHEN ${oldBytes} <> 0
      BEGIN
        UPDATE users SET storage_used_bytes = storage_used_bytes - ${oldBytes} WHERE id = OLD.user_id;
      END;
      CREATE TRIGGER ${table}_storage_usage_update AFTER UPDATE OF ${columns} ON ${table}
        WHEN OLD.user_id <> NEW.user_id OR ${oldBytes} <> ${newBytes}
      BEGIN
        UPDATE users SET storage_used_bytes = storage_used_bytes + ${newBytes} - ${oldBytes}
          WHERE id = NEW.user_id AND OLD.user_id = NEW.user_id;
        UPDATE users SET storage_used_bytes = storage_used_bytes - ${oldBytes}
          WHERE id = OLD.user_id AND OLD.user_id <> NEW.user_id AND ${oldBytes} <> 0;
        UPDATE users SET storage_used_bytes = storage_used_bytes + ${newBytes}
          WHERE id = NEW.user_id AND OLD.user_id <> NEW.user_id AND ${newBytes} <> 0;
      END;`);
  }
}

