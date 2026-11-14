// One-off recorder for Gmail API fixtures (P2b). Run by the owner on their own Mac:
//   pnpm build && pnpm exec electron scripts/record-gmail-fixtures.mjs
// Uses the account saved by MailPilot (vault + Keychain via safeStorage), calls a handful of read-only
// Gmail endpoints, and writes SCRUBBED responses to tests/fixtures/gmail/. Raw responses never touch disk.
// Every personal value is replaced; unknown string fields become "REDACTED" and are listed on stdout.
import { app, safeStorage } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { historyIds, internalDates, maps, redacted, scrub, scrubMessage } from './gmail-scrub.mjs'

const ROOT = join(import.meta.dirname, '..')
const OUT = join(ROOT, 'tests/fixtures/gmail')
const API = 'https://gmail.googleapis.com/gmail/v1/users/me'

app.setName('MailPilot')
app.setPath('userData', join(homedir(), 'Library/Application Support/MailPilot'))

// ---------- auth ----------
function env() {
  const e = {}
  for (const line of readFileSync(join(ROOT, '.env.local'), 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/)
    if (m) e[m[1]] = m[2]
  }
  return e
}

async function accessToken({ refresh = false } = {}) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('safeStorage unavailable')
  const db = new Database(join(app.getPath('userData'), 'mailpilot.db'), { readonly: true })
  const row = db.prepare("SELECT credential_ref FROM email_accounts WHERE provider_type = 'gmail' LIMIT 1").get()
  db.close()
  if (!row) throw new Error('No Gmail account connected in MailPilot')
  const tokens = JSON.parse(safeStorage.decryptString(readFileSync(join(app.getPath('userData'), 'vault', `${row.credential_ref}.bin`))))
  if (!refresh && tokens.expiresAt - 60_000 > Date.now()) return { token: tokens.accessToken, scope: '' }
  const e = env()
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', client_id: e.MAILPILOT_GOOGLE_CLIENT_ID, client_secret: e.MAILPILOT_GOOGLE_CLIENT_SECRET, refresh_token: tokens.refreshToken }),
  })
  if (!res.ok) throw new Error(`refresh failed: HTTP ${res.status}`)
  const body = await res.json()
  return { token: body.access_token, scope: body.scope ?? '' }
}

// ---------- recording ----------
async function main() {
  if (process.argv.includes('--writes')) return recordWrites()
  const { token } = await accessToken()
  const recorded = {}
  async function get(name, path, params = {}) {
    const url = new URL(API + path)
    for (const [k, v] of Object.entries(params)) for (const x of [v].flat()) url.searchParams.append(k, x)
    const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } })
    const body = await res.json()
    recorded[name] = { status: res.status, body }
    console.log(`${name}: HTTP ${res.status}${res.ok ? '' : ` ${body?.error?.status ?? ''} ${body?.error?.errors?.[0]?.reason ?? ''}`}`)
    return body
  }

  const profile = await get('profile', '/profile')
  if (recorded.profile.status !== 200) throw new Error('Gmail API refused the profile call; nothing was written')
  await get('labels.list', '/labels')
  const list = await get('messages.list', '/messages', { maxResults: 5 })
  const ids = (list.messages ?? []).map((m) => m.id)
  const att = await get('messages.list.has_attachment', '/messages', { maxResults: 1, q: 'has:attachment' })
  for (const [i, id] of ids.entries()) {
    await get(`messages.get.metadata.${i + 1}`, `/messages/${id}`, { format: 'metadata', metadataHeaders: ['From', 'To', 'Cc', 'Subject', 'Date'] })
  }
  for (const [i, id] of [...ids.slice(0, 3), ...(att.messages ?? []).map((m) => m.id)].entries()) {
    await get(`messages.get.full.${i + 1}`, `/messages/${id}`, { format: 'full' })
  }
  // A start point a little in the past so the response contains real history records.
  const oldest = recorded[`messages.get.metadata.${ids.length}`]?.body.historyId ?? profile.historyId
  await get('history.list', '/history', { startHistoryId: String(BigInt(oldest) - 50n), maxResults: 50 })
  await get('history.list.expired', '/history', { startHistoryId: '1' })
  await get('messages.get.missing', '/messages/0000000000000000', { format: 'metadata' })

  // Scrub everything, then resolve history IDs to an order-preserving synthetic sequence.
  const scrubbed = Object.fromEntries(Object.entries(recorded).map(([k, v]) => [
    k,
    { status: v.status, body: k.startsWith('messages.get.') && v.status === 200 ? scrubMessage(v.body) : scrub(v.body, k) },
  ]))
  const sorted = [...new Set(historyIds)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const rank = new Map(sorted.map((h, i) => [h, String(100000 + i * 10)]))
  const dates = [...new Set(internalDates)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const dateRank = new Map(dates.map((d, i) => [d, String(Date.UTC(2026, 9, 1) + i * 60_000)]))
  const json = JSON.stringify(
    scrubbed,
    (k, v) => (v && typeof v === 'object' && '__hist' in v ? rank.get(BigInt(v.__hist)) : v && typeof v === 'object' && '__idate' in v ? dateRank.get(BigInt(v.__idate)) : v),
    2,
  )

  mkdirSync(OUT, { recursive: true })
  for (const [name, value] of Object.entries(JSON.parse(json))) writeFileSync(join(OUT, `${name}.json`), JSON.stringify(value, null, 2) + '\n')
  console.log(`Wrote ${Object.keys(scrubbed).length} fixtures to tests/fixtures/gmail`)
  console.log('Fields replaced with REDACTED (review):', [...redacted].sort().join(', ') || 'none')
  const enc = [...(maps.get('subject') ?? new Map()).keys()].filter((s) => /=\?/.test(s)).length
  console.log(`Subjects that were RFC 2047 encoded-words: ${enc}`)
}

// ---------- writes (P4a) ----------
// `--writes`: records what Gmail answers to message changes. With a read-only token every change is refused (nothing
// changes in the mailbox). With a gmail.modify token it changes the newest INBOX message (star/unstar,
// trash/untrash) and restores it, but only when `--allow-mailbox-changes` is also given.
async function recordWrites() {
  const { token, scope } = await accessToken({ refresh: true })
  // Fail closed: without an explicit grant list we cannot know the token is read-only, so treat it as able to modify.
  const granted = scope.split(' ').filter(Boolean)
  const readOnly = granted.length > 0 && !granted.includes('https://www.googleapis.com/auth/gmail.modify') && !granted.includes('https://mail.google.com/')
  console.log(`token is read-only: ${readOnly}`)
  if (!readOnly && !process.argv.includes('--allow-mailbox-changes')) throw new Error('Refusing to change the mailbox without --allow-mailbox-changes')
  const recorded = {}
  async function call(name, method, path, body) {
    const res = await fetch(API + path, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
    })
    const json = await res.json()
    if (name) recorded[name] = { status: res.status, body: json }
    console.log(`${name ?? method + ' ' + path.split('/')[1]}: HTTP ${res.status}${res.ok ? '' : ` ${json?.error?.status ?? ''} ${json?.error?.errors?.[0]?.reason ?? ''}`}`)
    return { status: res.status, body: json }
  }
  const list = await call(null, 'GET', '/messages?labelIds=INBOX&maxResults=1')
  const id = list.body.messages?.[0]?.id
  if (!id) throw new Error('No INBOX message to use')
  const before = (await call(null, 'GET', `/messages/${id}?format=minimal`)).body.labelIds ?? []
  const starred = before.includes('STARRED')
  const first = await call(starred ? 'messages.modify.unstar' : 'messages.modify.star', 'POST', `/messages/${id}/modify`, starred ? { removeLabelIds: ['STARRED'] } : { addLabelIds: ['STARRED'] })
  if (first.status === 403) {
    recorded['messages.modify.insufficient_scope'] = recorded[starred ? 'messages.modify.unstar' : 'messages.modify.star']
    delete recorded[starred ? 'messages.modify.unstar' : 'messages.modify.star']
  } else if (first.status === 200) {
    await call(starred ? 'messages.modify.star' : 'messages.modify.unstar', 'POST', `/messages/${id}/modify`, starred ? { addLabelIds: ['STARRED'] } : { removeLabelIds: ['STARRED'] })
    await call('messages.trash', 'POST', `/messages/${id}/trash`)
    await call('messages.untrash', 'POST', `/messages/${id}/untrash`)
    await call('messages.modify.missing', 'POST', '/messages/0000000000000000/modify', { addLabelIds: ['STARRED'] })
    // Put the message back exactly as it was.
    const after = (await call(null, 'GET', `/messages/${id}?format=minimal`)).body.labelIds ?? []
    const add = before.filter((l) => !after.includes(l))
    const remove = after.filter((l) => !before.includes(l))
    if (add.length || remove.length) await call(null, 'POST', `/messages/${id}/modify`, { addLabelIds: add, removeLabelIds: remove })
    console.log(`restored labels: ${add.length || remove.length ? `added ${add.join(',')} removed ${remove.join(',')}` : 'nothing to restore'}`)
  }
  const scrubbed = Object.fromEntries(Object.entries(recorded).map(([k, v]) => [k, { status: v.status, body: v.status === 200 ? scrubMessage(v.body) : scrub(v.body, k) }]))
  const json = JSON.stringify(scrubbed, (k, v) => (v && typeof v === 'object' && '__hist' in v ? '100000' : v), 2)
  mkdirSync(OUT, { recursive: true })
  for (const [name, value] of Object.entries(JSON.parse(json))) writeFileSync(join(OUT, `${name}.json`), JSON.stringify(value, null, 2) + '\n')
  console.log(`Wrote ${Object.keys(scrubbed).join(', ')}`)
  console.log('Fields replaced with REDACTED (review):', [...redacted].sort().join(', ') || 'none')
}

app.whenReady().then(main).then(() => app.exit(0), (e) => { console.error('Recording failed:', e.message); app.exit(1) })
