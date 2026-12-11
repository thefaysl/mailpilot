-- A message kept only because a search found it at the provider: it can be opened, but it is in no list or count.
ALTER TABLE email_messages ADD COLUMN search_only INTEGER NOT NULL DEFAULT 0;
-- The unified list and search read newest first across all accounts.
CREATE INDEX email_messages_newest ON email_messages (received_at DESC, account_id, provider_message_id);
