# Provider Integration Guide

## General
Implement one provider at a time. Use official APIs where available, IMAP/SMTP otherwise. Capabilities must be explicit.

## Gmail — first
Use Gmail API and OAuth 2.0. Begin with least privilege. Sequence: connect/refresh → list labels → bounded initial history → fetch message/thread → persist normalized records and history cursor → incremental history sync → cursor-expiry recovery → search and mutations → draft/send/reply/forward/attachments. Gmail labels are not a single-folder model; preserve memberships.

## Microsoft Graph — second
Use delegated Graph permissions and public/native OAuth with PKCE as applicable. Use message/folder APIs and delta queries. Treat delta links as opaque. Handle expired delta state, throttling and Retry-After. Test personal and organisational accounts.

## IMAP/SMTP — iCloud, Yahoo, custom
Use TLS and validate certificates. Never silently downgrade to plaintext. Track UIDVALIDITY and UID per mailbox. Do not use sequence numbers as stable IDs. Use IDLE with reconnect and polling fallback. Handle mailbox changes. SMTP acceptance is not proof of final delivery. Reconcile Sent folder carefully because servers differ on automatic sent-copy storage.

## iCloud
Use app-specific password if required. Never request primary Apple Account password. Verify current Apple configuration requirements during implementation.

## Yahoo
Verify current Yahoo IMAP/SMTP and app-password requirements during implementation; do not hardcode undocumented assumptions.

## Custom domain
Form fields: address, display name, IMAP host/port/TLS, SMTP host/port/TLS, username and app password/password. Validate before saving; show actionable errors without revealing credentials.

## Tests
Use synthetic fixtures. Test pagination, rate limits, token expiry, malformed responses, duplicate events, cursor expiry, network timeouts and partial failures. CI never requires real credentials.
