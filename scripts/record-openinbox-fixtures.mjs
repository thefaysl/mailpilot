// One-off recorder for OpenInbox fixtures (P3b). Run by the owner after connecting OpenInbox in Harbor Mail:
//   pnpm exec electron scripts/record-openinbox-fixtures.mjs
// Read-only: GET requests only, with the session Harbor Mail saved (vault + Keychain via safeStorage). About ten
// requests in total, well inside the free Cloudflare D1 budget. Writes SCRUBBED fixtures to tests/fixtures/openinbox/;
// raw responses never touch disk, and only HTTP statuses and error codes are printed.
import { app, safeStorage } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { redacted, resolve, scrub } from './openinbox-scrub.mjs'

const ROOT = join(import.meta.dirname, '..')
const OUT = join(ROOT, 'tests/fixtures/openinbox')
const OWN_ERRORS = new Set(['safeStorage unavailable', 'No OpenInbox account connected in Harbor Mail'])

// Internal name, so this reads the same data folder and Keychain key as the app (see CLAUDE.md).
app.setName('MailPilot')
app.setPath('userData', join(homedir(), 'Library/Application Support/MailPilot'))

/** Every connected OpenInbox login, in connection order. */
function savedAll() {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('safeStorage unavailable')
  const db = new Database(join(app.getPath('userData'), 'mailpilot.db'), { readonly: true })
  const rows = db.prepare("SELECT credential_ref FROM email_accounts WHERE provider_type = 'openinbox' ORDER BY created_at").all()
  db.close()
  if (!rows.length) throw new Error('No OpenInbox account connected in Harbor Mail')
  return rows.map((r) => JSON.parse(safeStorage.decryptString(readFileSync(join(app.getPath('userData'), 'vault', `${r.credential_ref}.bin`)))))
}

async function main() {
  const recorded = {}
  for (const [n, account] of savedAll().entries()) await record(account, `login${n + 1}.`, recorded)
  const out = resolve(Object.fromEntries(Object.entries(recorded).map(([k, v]) => [k, { status: v.status, body: scrub(v.body) }])))
  mkdirSync(OUT, { recursive: true })
  for (const [name, value] of Object.entries(out)) writeFileSync(join(OUT, `${name}.json`), JSON.stringify(value, null, 2) + '\n')
  console.log(`Wrote ${Object.keys(out).length} fixtures to tests/fixtures/openinbox`)
  console.log('Fields replaced with REDACTED (review):', [...redacted].sort().join(', ') || 'none')
}

async function record({ origin, cookies }, prefix, recorded) {
  const cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ')
  async function get(short, path) {
    const name = prefix + short
    const res = await fetch(`${origin}/api${path}`, { headers: { accept: 'application/json', cookie } })
    const body = await res.json().catch(() => null)
    recorded[name] = { status: res.status, body }
    console.log(`${name}: HTTP ${res.status}${res.ok ? '' : ` ${body?.error?.code ?? ''}`}`)
    return res.ok ? body : null
  }

  const session = await get('auth.session', '/auth/session')
  if (!session?.user) throw new Error('session expired: reconnect OpenInbox in Harbor Mail first')
  await get('mailboxes', '/mailboxes')
  await get('sync', '/sync')
  const inbox = await get('threads.inbox', '/threads?mailbox=all&view=inbox')
  await get('threads.sent', '/threads?mailbox=all&view=sent')
  const threads = (inbox?.threads ?? []).slice(0, 3)
  for (const [i, t] of threads.entries()) {
    const full = await get(`thread.${i + 1}`, `/threads/${t.id}`)
    const deferred = (full?.messages ?? []).find((m) => m.htmlDeferred || m.truncated)
    if (deferred && !recorded[prefix + 'message.body']) await get('message.body', `/messages/${deferred.id}/body`)
  }
  await get('thread.missing', '/threads/1')
  // What an expired session looks like (no cookies sent).
  const anon = await fetch(`${origin}/api/sync`, { headers: { accept: 'application/json' } })
  recorded[prefix + 'sync.unauthorized'] = { status: anon.status, body: await anon.json().catch(() => null) }
}

app.whenReady().then(main).then(
  () => app.exit(0),
  (e) => {
    // Codes only: server text can echo account details.
    console.error('Recording failed:', OWN_ERRORS.has(e?.message) || /^session expired/.test(e?.message ?? '') ? e.message : (e?.code ?? e?.name ?? 'error'))
    app.exit(1)
  },
)
