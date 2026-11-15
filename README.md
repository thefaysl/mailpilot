# Harbor Mail — Mac-first Email Client

A local-first desktop email client that consolidates multiple real email accounts into one unified inbox. Shown as
**Harbor Mail** since 2026-11-15; the internal name stays **MailPilot** (Keychain key, data folder, code identifiers;
see `CLAUDE.md`). Build order and status: `docs/PLAN.md`.

## Approved direction
- macOS first; design for Windows/Linux portability later.
- Electron + React + TypeScript + Vite.
- Local-first SQLite cache; provider servers remain the source of truth.
- Gmail first, Microsoft Graph second, then IMAP/SMTP for iCloud, Yahoo and custom domains.
- No AI, OpenRouter, Ollama, summaries, briefings or automation in Phase 1.

## Start on your Mac
1. Create `~/Projects/mailpilot`.
2. Extract this ZIP so `CLAUDE.md` is at the project root.
3. Open Terminal in that folder and run `claude`.
4. Ask Claude Code to read `CLAUDE.md` and every file in `docs/`.
5. Start with the first prompt in `docs/08-claude-code-build-prompts.md`.

This pack is a blueprint, not a finished app. Provider OAuth registration and implementation are still required. Never paste real tokens or passwords into prompts or source files.
