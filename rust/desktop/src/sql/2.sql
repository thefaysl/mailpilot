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
