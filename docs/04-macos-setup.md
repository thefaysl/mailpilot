# Fresh macOS Setup

## Prerequisites
Install current supported Node LTS, pnpm, Git, Claude Code and Xcode Command Line Tools as required by native dependencies. Verify:
```bash
xcode-select --install
node --version
git --version
claude --version
corepack enable
corepack prepare pnpm@latest --activate
pnpm --version
```

## Fresh project
```bash
mkdir -p ~/Projects/mailpilot
cd ~/Projects/mailpilot
```
Extract this ZIP so `CLAUDE.md` is at the repository root. Run `claude`. First ask it to read `CLAUDE.md` and all `docs/`, inspect the repository and propose Milestone 1 only. Do not connect real providers until the secure foundation is reviewed.

## Google OAuth
Create Google Cloud project, enable Gmail API, configure consent screen/test users, register native/desktop OAuth client per current Google guidance, use state validation and PKCE where supported. Do not embed confidential client secrets. Begin with least-privilege/read-only scopes; request send/modify scopes only when needed.

## Microsoft
Register app in Microsoft Entra, choose supported account types, request minimum delegated scopes, use native/public flow and PKCE as current guidance requires. Test personal and work/school accounts separately.

## iCloud/Yahoo
Verify current provider app-password and IMAP/SMTP requirements from official documentation. Never request primary Apple Account password.

## Secrets
Never commit tokens, app passwords, private keys, real mailbox fixtures or local databases. Use `.env.example` only for non-secret config names. Ignore `.env`, databases, logs, build outputs and credentials.

## Scripts
Claude Code should create and document `pnpm dev`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, `pnpm package:mac`. Do not assume they exist before implementation.

## Distribution
Later configure Developer ID signing, hardened runtime, notarization, entitlements, DMG and secure updates. Never commit signing certificates or notarization credentials.
