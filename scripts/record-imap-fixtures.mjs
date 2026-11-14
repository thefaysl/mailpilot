// One-off recorder for IMAP fixtures (P3a). Run by the owner on their own Mac after adding an IMAP account in MailPilot:
//   pnpm exec electron scripts/record-imap-fixtures.mjs
// Read-only: EXAMINE (never SELECT), no flag changes. Uses the IMAP server and login saved by MailPilot (vault + Keychain via
// safeStorage) and writes SCRUBBED fixtures to tests/fixtures/imap/. Raw responses never touch disk.
import { app, safeStorage } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { ImapFlow } from 'imapflow'
import { redacted, resolveDates, scrubMailbox, scrubMessage } from './imap-scrub.mjs'

const ROOT = join(import.meta.dirname, '..')
const OUT = join(ROOT, 'tests/fixtures/imap')

app.setName('MailPilot')
app.setPath('userData', join(homedir(), 'Library/Application Support/MailPilot'))

function credential() {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('safeStorage unavailable')
  const db = new Database(join(app.getPath('userData'), 'mailpilot.db'), { readonly: true })
  const row = db.prepare("SELECT credential_ref FROM email_accounts WHERE provider_type = 'imap' LIMIT 1").get()
  db.close()
  if (!row) throw new Error('No IMAP account connected in MailPilot')
  return JSON.parse(safeStorage.decryptString(readFileSync(join(app.getPath('userData'), 'vault', `${row.credential_ref}.bin`))))
}

const OWN_ERRORS = new Set(['safeStorage unavailable', 'No IMAP account connected in MailPilot'])
const FETCH = { uid: true, flags: true, envelope: true, internalDate: true, bodyStructure: true, size: true }

async function main() {
  const { host, port, username, password } = credential()
  const client = new ImapFlow({
    host,
    port,
    secure: true,
    tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    auth: { user: username, pass: password },
    logger: false,
  })
  client.on('error', () => undefined)
  await client.connect()
  const out = {}
  try {
    out.capabilities = [...client.capabilities.keys()].sort()
    console.log('capabilities:', out.capabilities.join(' '))
    const list = await client.list({ statusQuery: { messages: true, uidNext: true, uidValidity: true, unseen: true, highestModseq: true } })
    out.mailboxes = list.map(scrubMailbox)
    console.log(`mailboxes: ${list.length} (special-use: ${list.filter((m) => m.specialUse).map((m) => m.specialUse).join(', ')})`)

    const inbox = await client.mailboxOpen('INBOX', { readOnly: true })
    out['inbox.open'] = scrubMailbox(inbox)
    const from = Math.max(1, inbox.exists - 9)
    const msgs = []
    if (inbox.exists) for await (const m of client.fetch(`${from}:*`, FETCH)) msgs.push(m)
    out['inbox.messages'] = msgs.map(scrubMessage)
    // What a "nothing new" incremental fetch looks like (UID range past the end).
    const after = []
    for await (const m of client.fetch(`${inbox.uidNext}:*`, { uid: true, flags: true }, { uid: true })) after.push(m)
    out['inbox.fetch.past-end'] = after.map(scrubMessage)
    console.log(`INBOX: exists ${inbox.exists}, recorded ${msgs.length}; past-end fetch returned ${after.length}`)
  } finally {
    await client.logout().catch(() => undefined)
  }

  mkdirSync(OUT, { recursive: true })
  for (const [name, value] of Object.entries(resolveDates(out))) writeFileSync(join(OUT, `${name}.json`), JSON.stringify(value, null, 2) + '\n')
  console.log(`Wrote ${Object.keys(out).length} fixtures to tests/fixtures/imap`)
  console.log('Fields replaced with REDACTED (review):', [...redacted].sort().join(', ') || 'none')
}

app.whenReady().then(main).then(
  () => app.exit(0),
  (e) => {
    // Codes only: server text can echo account details.
    console.error('Recording failed:', e?.authenticationFailed ? 'login rejected' : (e?.code ?? (OWN_ERRORS.has(e?.message) ? e.message : `${e?.name ?? 'error'} ${e?.responseStatus ?? ''}`)))
    app.exit(1)
  },
)
