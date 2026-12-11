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
