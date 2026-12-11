import Database from 'better-sqlite3'

export interface Migration {
  version: number
  sql: string
}

// Append only. Never edit a shipped migration; add a new one.
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE local_preferences (
        key        TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
    `,
  },
  {
    // User data, never wiped. Tokens are not stored here; credential_ref names an encrypted vault entry.
    version: 2,
    sql: `
      CREATE TABLE email_accounts (
        id                  TEXT PRIMARY KEY,
        provider_type       TEXT NOT NULL,
        provider_account_id TEXT NOT NULL,
        email_address       TEXT NOT NULL,
        connection_status   TEXT NOT NULL CHECK (connection_status IN ('connected', 'auth_expired')),
        credential_ref      TEXT NOT NULL UNIQUE,
        created_at          TEXT NOT NULL,
        updated_at          TEXT NOT NULL,
        UNIQUE (provider_type, provider_account_id)
      ) STRICT;
    `,
  },
  {
    // Mail cache. Every row is scoped by account and cascades away on disconnect. Safe to wipe and resync.
    version: 3,
    sql: `
      CREATE TABLE email_folders (
        account_id         TEXT NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
        provider_folder_id TEXT NOT NULL,
        name               TEXT NOT NULL,
        is_system          INTEGER NOT NULL,
        PRIMARY KEY (account_id, provider_folder_id)
      ) STRICT;
      CREATE TABLE email_messages (
        account_id          TEXT NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
        provider_message_id TEXT NOT NULL,
        provider_thread_id  TEXT NOT NULL,
        from_header         TEXT NOT NULL,
        to_header           TEXT NOT NULL,
        cc_header           TEXT NOT NULL,
        subject             TEXT NOT NULL,
        snippet             TEXT NOT NULL,
        received_at         INTEGER NOT NULL,
        unread              INTEGER NOT NULL,
        starred             INTEGER NOT NULL,
        body_html           TEXT,
        body_text           TEXT,
        attachment_count    INTEGER,
        PRIMARY KEY (account_id, provider_message_id)
      ) STRICT;
      CREATE INDEX email_messages_by_date ON email_messages (account_id, received_at DESC);
      CREATE TABLE message_folder_memberships (
        account_id          TEXT NOT NULL,
        provider_message_id TEXT NOT NULL,
        provider_folder_id  TEXT NOT NULL,
        PRIMARY KEY (account_id, provider_folder_id, provider_message_id),
        FOREIGN KEY (account_id, provider_message_id)
          REFERENCES email_messages(account_id, provider_message_id) ON DELETE CASCADE
      ) STRICT;
      CREATE TABLE sync_states (
        account_id  TEXT PRIMARY KEY REFERENCES email_accounts(id) ON DELETE CASCADE,
        cursor      TEXT,
        last_sync_at TEXT
      ) STRICT;
    `,
  },
  {
    // P4b. outbox is user data (drafts and what was sent from this Mac): never wiped with the mail cache, and a draft
    // outlives its account (account_id becomes NULL on disconnect). "sent" cannot be stored without the provider's id.
    // message_attachments is cache: the attachment list read with a message body.
    version: 4,
    sql: `
      CREATE TABLE outbox (
        id                  TEXT PRIMARY KEY,
        account_id          TEXT REFERENCES email_accounts(id) ON DELETE SET NULL,
        state               TEXT NOT NULL CHECK (state IN ('draft', 'queued', 'sending', 'sent', 'failed', 'unknown')),
        to_text             TEXT NOT NULL,
        cc_text             TEXT NOT NULL,
        bcc_text            TEXT NOT NULL,
        subject             TEXT NOT NULL,
        body                TEXT NOT NULL,
        reply_to            TEXT,
        provider_message_id TEXT,
        error               TEXT,
        created_at          TEXT NOT NULL,
        updated_at          TEXT NOT NULL,
        CHECK (state <> 'sent' OR provider_message_id IS NOT NULL)
      ) STRICT;
      CREATE TABLE message_attachments (
        account_id          TEXT NOT NULL,
        provider_message_id TEXT NOT NULL,
        attachment_id       TEXT NOT NULL,
        filename            TEXT NOT NULL,
        mime_type           TEXT NOT NULL,
        size                INTEGER NOT NULL,
        PRIMARY KEY (account_id, provider_message_id, attachment_id),
        FOREIGN KEY (account_id, provider_message_id)
          REFERENCES email_messages(account_id, provider_message_id) ON DELETE CASCADE
      ) STRICT;
    `,
  },
]

export function schemaVersion(db: Database.Database): number {
  return db.pragma('user_version', { simple: true }) as number
}

/**
 * Applies pending migrations in order, each in its own transaction with the
 * version bump. A failing migration rolls back and throws; data is never reset.
 */
export function migrate(db: Database.Database, migrations: Migration[] = MIGRATIONS): number {
  migrations.forEach((m, i) => {
    if (!Number.isInteger(m.version) || m.version !== i + 1) {
      throw new Error(`Migrations must be numbered 1..n in order; got ${m.version} at index ${i}`)
    }
  })
  const current = schemaVersion(db)
  if (current > migrations.length) {
    throw new Error(`Database schema v${current} is newer than this app (v${migrations.length})`)
  }
  for (const m of migrations.slice(current)) {
    db.transaction(() => {
      db.exec(m.sql)
      db.pragma(`user_version = ${m.version}`)
    })()
  }
  return schemaVersion(db)
}

/** Proves FTS5 is compiled in by indexing and matching a row in a temp table. */
export function hasFts5(db: Database.Database): boolean {
  try {
    db.exec(`CREATE VIRTUAL TABLE temp.fts5_probe USING fts5(body);
             INSERT INTO temp.fts5_probe(body) VALUES ('hello mailpilot');`)
    const row = db.prepare(`SELECT count(*) AS n FROM fts5_probe WHERE fts5_probe MATCH 'mailpilot'`).get() as { n: number }
    return row.n === 1
  } catch {
    return false
  } finally {
    try {
      db.exec('DROP TABLE IF EXISTS temp.fts5_probe')
    } catch {
      // Best effort: a leftover temp table vanishes with the connection.
    }
  }
}

export function openDatabase(file: string): Database.Database {
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  migrate(db)
  return db
}
