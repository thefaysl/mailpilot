# SQLite Data Model

Use UUID internal IDs, migrations and account-scoped provider IDs.

- `email_accounts`: id, provider_type, email_address, display_name, enabled/default flags, connection_status, last_sync_at, timestamps.
- `credential_references`: id, account_id unique, opaque vault_key, credential_kind, timestamps. Never store secret values.
- `sync_states`: account_id, resource_key, cursor_type/value, last success/attempt, status, error code.
- `email_folders`: id, account_id, provider_folder_id, name, folder_type, parent, is_system, capabilities. Unique(account_id, provider_folder_id).
- `email_threads`: id, account_id, provider_thread_id, normalized subject, latest message time. Unique(account_id, provider_thread_id).
- `email_messages`: id, account_id, folder/thread refs, provider_message_id, internet_message_id, sender/recipients, subject/snippet, optional text/sanitized HTML body, sent/received timestamps, read/star flags, attachment flag, allowlisted provider metadata, timestamps. Unique(account_id, provider_message_id).
- `message_folder_memberships`: message_id + folder_id; supports multi-label semantics.
- `email_attachments`: id, message_id, provider_attachment_id, filename, MIME, size, downloaded flag, relative path, hash.
- `local_preferences`: key, JSON value, updated_at.

## Integrity
Every repository query scopes by account. Never lookup provider ID alone. Use transactions for message/folder/cursor changes. Store dates in UTC. Keep large attachment binaries outside SQLite and download on demand. Define cache clearing and account-removal behaviour.

## Search
Use SQLite FTS5 if present in packaged build; verify in CI and packaged builds. Index selected fields, update transactionally and scope results to connected accounts.
