# P2a — Gmail sign-in

Branch: `p2a-gmail-signin`. Scope per `docs/PLAN.md`. Sign-in and account lifecycle only; no mail is read yet.

## Setup
- Owner (live use only): `.env.local` (git-ignored, 0600) with `MAILPILOT_GOOGLE_CLIENT_ID=<Desktop app client ID>` and
  `MAILPILOT_GOOGLE_CLIENT_SECRET=<its secret>` from the Desktop client JSON. electron-vite bakes both into the main bundle at
  build time (`envPrefix: 'MAILPILOT_GOOGLE_'`). Google treats both as non-confidential for installed apps.
- Reviewer: nothing. Without `.env.local` the build works and **Connect Gmail** answers "not configured". All
  acceptance tests use a local fake OAuth server (`tests/unit/fake-google.ts`), never Google.

## Acceptance checks

| # | Criterion | Command | Expected |
|---|---|---|---|
| 1 | Lint, types, unit tests, build | `pnpm verify` | exit 0, `Tests 62 passed (62)` |
| 2 | PKCE S256 matches RFC 7636 test vector; auth URL has `state`, S256, offline access, no secret | `pnpm test` | `oauth.test.ts` passes |
| 2a | Token requests carry the client secret; without it the (fake, like real) endpoint refuses and the UI shows the code | `pnpm test` | `…without the client secret Google refuses the exchange…` |
| 3 | Loopback flow against fake server: code exchange succeeds only if SHA-256(verifier) matches the challenge | `pnpm test` | `accounts.test.ts › connects through the loopback flow…` |
| 3a | ID token `iss`, `aud` (= our client ID) and `exp` are checked; a token for another client creates no account | `pnpm test` | `idTokenClaims › rejects …` (7), `…ID token issued for another client` |
| 3b | A new connect cancels any pending one, including one whose listener is still starting; nothing stays listening | `pnpm test` | `…a second connect cancels the pending one` |
| 4 | **State mismatch** rejected; the code is never exchanged | `pnpm test` | `…state does not match…` (0 token requests) |
| 5 | **Wrong PKCE verifier** → no account created | `pnpm test` | `…PKCE verifier does not match…` |
| 6 | **Refresh**: stored access token reused until near expiry, then refreshed | `pnpm test` | `…then refreshes` |
| 7 | **Revoked token** → account `auth_expired`; later `accessToken()` calls fail without contacting Google | `pnpm test` | `…revoked refresh token marks the account auth_expired` |
| 8 | Offline status check does not mark accounts expired | `pnpm test` | `…treats network failure as offline…` |
| 9 | **`safeStorage` unavailable → connect refused** before any browser or network activity | `pnpm test` | `…secure storage is unavailable…` |
| 10 | **No token in DB file, WAL/SHM, console output, or vault plaintext**; DB holds only an opaque `credential_ref` | `pnpm test` | `no token leaks › …` |
| 11 | Disconnect revokes at Google, deletes vault file and row; still cleans up when offline | `pnpm test` | `disconnect …` (2 tests) |
| 12 | Reconnect of the same Google account (`sub`) updates, never duplicates | `pnpm test` | `reconnecting the same Google account…` |
| 13 | Packaged app: schema v2, API is exactly the 5 named calls, accounts pane offers Connect Gmail | `pnpm verify:packaged` | `10 passed` |
| 14 | Packaged app: main rejects a non-UUID `disconnectAccount` id at runtime (`invalid payload`) | `pnpm verify:packaged` | (included in 13) |

Leak test method: every value the fake server issues (codes, access and refresh tokens) contains the marker
`SECRETTOKEN`, so one marker search covers all of them. The app has no logger; the console is the only output
channel, and it is captured for a full connect, refresh and failed-connect cycle.

### Mutation evidence (2026-11-14)
Each change below was applied alone and made `pnpm test` fail, then reverted (run before Codex round 1, 57 tests):
no state check (1 failed) · `code_challenge_method=plain` (2) · challenge = verifier (8) · fail-closed check removed (1) ·
`auth_expired` not recorded (2) · refresh token written into SQLite (1) · offline check marks expired (1).

## Results recorded on the owner's Mac (2026-11-14, macOS 27.2.1 arm64)
- `pnpm verify` → exit 0, `Test Files 4 passed`, `Tests 62 passed` (after the client-secret fix).
- `pnpm verify:packaged` → `10 passed`.
- **Live sign-in (manual check 1) passed** with the owner's Gmail test user: account listed as connected; schema v2;
  vault file 0600 in a 0700 dir, starts with the `v10` safeStorage (Keychain) header; `grep` for `ya29.` (access) and
  `1//0` (refresh) in `mailpilot.db`, `-wal`, `-shm` and the vault file → 0 matches.

## Design notes for review
- **Client secret is sent.** Google's desktop-app docs list `client_secret` as *optional*, but the live token
  endpoint answered `invalid_request: client_secret is missing` without it (2026-11-14). Google documents desktop
  secrets as non-confidential, so it is baked into the local build like the client ID (never committed). Security
  rests on PKCE + `state` + loopback, not on the secret. The fake server requires it, matching Google.
- `src/core/google/oauth.ts` is portable (injected `fetch`, Web Crypto, Zod). Errors carry a short code only;
  arbitrary provider text never enters an error message.
- Loopback receiver (`src/main/auth/loopback.ts`): `127.0.0.1`, random port, one fixed path, single use, 5-min
  timeout, static response page (no reflection of query parameters). A new connect cancels a pending one.
- ID token: signature check skipped as OIDC Core §3.1.3.7 allows for a token received straight from Google's
  token endpoint over TLS; `iss`, `aud` and `exp` are still validated before `sub`/`email` are used.
- Vault (`src/main/vault.ts`): one encrypted file per account in `userData/vault` (0600, dir 0700), keyed by a
  UUID (path-traversal-safe). In the app the encryptor is Electron `safeStorage` (key in macOS Keychain).
- Schema v2 adds `email_accounts` (user data, never wiped). Deviation from `docs/03-data-model.md`: the opaque
  credential reference is a column (`credential_ref`), not a separate `credential_references` table.
- Scopes: `openid email gmail.readonly`. `gmail.readonly` is requested now so P2b does not need a second consent.
- Main's `fetch` has a 15 s timeout so an offline status check cannot hang.

## Known limitations / deferred
- **Do not distribute a build with the client secret baked in.** Acceptable for this personal build (Codex review
  round 3); P7 must revisit it before any distributed release.
- **Google "Testing" mode issues refresh tokens that expire after 7 days.** The app shows "Sign-in expired →
  Reconnect". Moving the consent screen to "In production" (unverified, ≤100 users) avoids this; owner's choice.
- No access-token consumer yet; P2b uses `AccountService.accessToken()`.
- Status is checked once at startup (`checkAccounts`), not periodically.
- An orphan vault file can remain if the app dies between writing the credential and the row; harmless, not
  yet garbage-collected.

## Manual checks (owner, real Google account)
1. `pnpm package:mac`, open `release/mac-arm64/MailPilot.app`, click **Connect Gmail** → browser shows Google
   consent for MailPilot → approve → tab says "You can close this tab" → your address appears in Accounts.
2. Quit and reopen the app → account still listed, no "Sign-in expired".
3. In Google Account → Security → Third-party access, remove MailPilot. Wait over an hour (the cached access token stays valid until then), reopen the app →
   "Sign-in expired" with
   **Reconnect**; reconnect works and does not duplicate the account.
4. **Disconnect** → confirm dialog → account gone; MailPilot no longer listed in Google's third-party access.
5. `sqlite3 ~/Library/Application\ Support/MailPilot/mailpilot.db .dump | grep -c ya29` → `0`.
