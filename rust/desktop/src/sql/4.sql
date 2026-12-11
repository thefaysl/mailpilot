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
