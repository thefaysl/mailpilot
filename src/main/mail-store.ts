// SQLite side of the mail cache. Every query is scoped by account_id: provider IDs are not globally unique.
import type Database from 'better-sqlite3'
import type { AttachmentInfo, Changes, SyncStore } from '../core/provider'
import type { LabelSummary, MessageQuery, MessageSummary } from '../shared/api'

/** The cache behind every provider's sync (the SyncStore of the provider contract), scoped to one account. */
export function mailStore(db: Database.Database, accountId: string): SyncStore {
  const upsertMsg = db.prepare(
    `INSERT INTO email_messages (account_id, provider_message_id, provider_thread_id, from_header, to_header, cc_header,
       subject, snippet, received_at, unread, starred)
     VALUES (@a, @id, @threadId, @from, @to, @cc, @subject, @snippet, @date, @unread, @starred)
     ON CONFLICT (account_id, provider_message_id) DO UPDATE SET
       provider_thread_id = excluded.provider_thread_id, from_header = excluded.from_header, to_header = excluded.to_header,
       cc_header = excluded.cc_header, subject = excluded.subject, snippet = excluded.snippet,
       received_at = excluded.received_at, unread = excluded.unread, starred = excluded.starred,
       -- A thread that got a newer message (OpenInbox) has a stale cached body: drop it so it is read again on open.
       body_html = CASE WHEN excluded.received_at > email_messages.received_at THEN NULL ELSE email_messages.body_html END,
       body_text = CASE WHEN excluded.received_at > email_messages.received_at THEN NULL ELSE email_messages.body_text END,
       attachment_count = CASE WHEN excluded.received_at > email_messages.received_at THEN NULL ELSE email_messages.attachment_count END`,
  )
  const clearMemberships = db.prepare('DELETE FROM message_folder_memberships WHERE account_id = ? AND provider_message_id = ?')
  const addMembership = db.prepare(
    'INSERT OR IGNORE INTO message_folder_memberships (account_id, provider_message_id, provider_folder_id) VALUES (?, ?, ?)',
  )
  const deleteMsg = db.prepare('DELETE FROM email_messages WHERE account_id = ? AND provider_message_id = ?')
  const clearFolders = db.prepare('DELETE FROM email_folders WHERE account_id = ?')
  const addFolder = db.prepare('INSERT INTO email_folders (account_id, provider_folder_id, name, is_system) VALUES (?, ?, ?, ?)')
  const setCursor = db.prepare(
    `INSERT INTO sync_states (account_id, cursor, last_sync_at) VALUES (?, ?, ?)
     ON CONFLICT (account_id) DO UPDATE SET cursor = excluded.cursor, last_sync_at = excluded.last_sync_at`,
  )

  const clearMessages = db.prepare('DELETE FROM email_messages WHERE account_id = ?')
  const keepOnly = db.prepare('DELETE FROM email_messages WHERE account_id = ? AND provider_message_id NOT IN (SELECT value FROM json_each(?))')

  const apply = db.transaction((c: Changes) => {
    if (c.replace) clearMessages.run(accountId)
    clearFolders.run(accountId)
    for (const l of c.labels) addFolder.run(accountId, l.id, l.name, l.type === 'system' ? 1 : 0)
    for (const m of c.upserts) {
      upsertMsg.run({ ...m, a: accountId, unread: m.unread ? 1 : 0, starred: m.starred ? 1 : 0 })
      clearMemberships.run(accountId, m.id)
      for (const l of m.labelIds) addMembership.run(accountId, m.id, l)
    }
    for (const id of c.deletes) deleteMsg.run(accountId, id)
    if (c.keepOnly) keepOnly.run(accountId, JSON.stringify(c.keepOnly))
    setCursor.run(accountId, c.cursor, new Date().toISOString())
  })

  return {
    cursor: () =>
      (db.prepare('SELECT cursor FROM sync_states WHERE account_id = ?').get(accountId) as { cursor: string | null } | undefined)
        ?.cursor ?? null,
    apply,
  }
}

// Labels shown in the sidebar: the useful system ones first, then the user's own labels.
const SYSTEM_ORDER = ['INBOX', 'STARRED', 'IMPORTANT', 'SENT', 'ARCHIVE', 'DRAFT', 'SPAM', 'TRASH']

export function listLabels(db: Database.Database, accountId: string): LabelSummary[] {
  const rows = db
    .prepare('SELECT provider_folder_id AS id, name, is_system FROM email_folders WHERE account_id = ?')
    .all(accountId) as { id: string; name: string; is_system: number }[]
  const system = SYSTEM_ORDER.flatMap((id) => rows.filter((r) => r.id === id))
  const user = rows.filter((r) => !r.is_system).sort((a, b) => a.name.localeCompare(b.name))
  return [...system, ...user].map((r) => ({ id: r.id, name: r.is_system ? r.name.charAt(0) + r.name.slice(1).toLowerCase() : r.name }))
}

interface MessageRow {
  provider_message_id: string
  account_id: string
  from_header: string
  to_header: string
  cc_header: string
  subject: string
  snippet: string
  received_at: number
  unread: number
  starred: number
}

const toSummary = (r: MessageRow): MessageSummary => ({
  accountId: r.account_id,
  id: r.provider_message_id,
  from: r.from_header,
  to: r.to_header,
  cc: r.cc_header,
  subject: r.subject,
  snippet: r.snippet,
  date: r.received_at,
  unread: r.unread === 1,
  starred: r.starred === 1,
})

export function listMessages(db: Database.Database, accountId: string, labelId: string, limit = 200): MessageSummary[] {
  return queryMessages(db, { accountId, labelId, unreadOnly: false, starredOnly: false }, limit)
}

/**
 * The message list for one account or, with `accountId: null`, all accounts merged (the unified inbox). Every row
 * keeps its account id: the same Gmail id in two accounts is two messages. Ties are broken by account and id so the
 * order never shuffles between reloads.
 */
export function queryMessages(db: Database.Database, q: MessageQuery, limit = 300): MessageSummary[] {
  const rows = db
    .prepare(
      `SELECT m.* FROM email_messages m
       JOIN message_folder_memberships f
         ON f.account_id = m.account_id AND f.provider_message_id = m.provider_message_id
       WHERE (@account IS NULL OR m.account_id = @account) AND f.provider_folder_id = @label
         AND (@unread = 0 OR m.unread = 1) AND (@starred = 0 OR m.starred = 1)
         -- Same rule as visibleIn() in shared/api: Trash and Spam hide a message from every other label.
         AND (f.provider_folder_id IN ('TRASH', 'SPAM') OR NOT EXISTS (
           SELECT 1 FROM message_folder_memberships h
           WHERE h.account_id = m.account_id AND h.provider_message_id = m.provider_message_id AND h.provider_folder_id IN ('TRASH', 'SPAM')))
       ORDER BY m.received_at DESC, m.account_id, m.provider_message_id LIMIT @limit`,
    )
    .all({ account: q.accountId, label: q.labelId, unread: q.unreadOnly ? 1 : 0, starred: q.starredOnly ? 1 : 0, limit }) as MessageRow[]
  return rows.map(toSummary)
}

export function getMessage(db: Database.Database, accountId: string, id: string) {
  const r = db
    .prepare('SELECT * FROM email_messages WHERE account_id = ? AND provider_message_id = ?')
    .get(accountId, id) as (MessageRow & { body_html: string | null; body_text: string | null; attachment_count: number | null }) | undefined
  return (
    r && {
      summary: toSummary(r),
      labels: labelsOf(db, accountId, id),
      bodyHtml: r.body_html,
      bodyText: r.body_text,
      attachmentCount: r.attachment_count,
      attachments: db
        .prepare(
          'SELECT attachment_id AS id, filename, mime_type AS mimeType, size FROM message_attachments WHERE account_id = ? AND provider_message_id = ? ORDER BY rowid',
        )
        .all(accountId, id) as AttachmentInfo[],
    }
  )
}

/** Unread messages in each account's Inbox (same Trash/Spam rule as the lists). */
export function unreadCounts(db: Database.Database): { accountId: string; unread: number }[] {
  return db
    .prepare(
      `SELECT m.account_id AS accountId, count(*) AS unread FROM email_messages m
       JOIN message_folder_memberships f
         ON f.account_id = m.account_id AND f.provider_message_id = m.provider_message_id AND f.provider_folder_id = 'INBOX'
       WHERE m.unread = 1 AND NOT EXISTS (
         SELECT 1 FROM message_folder_memberships h
         WHERE h.account_id = m.account_id AND h.provider_message_id = m.provider_message_id AND h.provider_folder_id IN ('TRASH', 'SPAM'))
       GROUP BY m.account_id`,
    )
    .all() as { accountId: string; unread: number }[]
}

function labelsOf(db: Database.Database, accountId: string, id: string): string[] {
  return (
    db
      .prepare('SELECT provider_folder_id AS l FROM message_folder_memberships WHERE account_id = ? AND provider_message_id = ? ORDER BY 1')
      .all(accountId, id) as { l: string }[]
  ).map((r) => r.l)
}

/**
 * Applies the labels Gmail reported after a change: flags and memberships in one transaction. Returns false (and
 * writes nothing) when the cached message is gone, e.g. a sync removed it while the request was in flight.
 */
export function applyLabels(db: Database.Database, accountId: string, id: string, labelIds: string[]): boolean {
  return db.transaction(() => {
    const { changes } = db.prepare('UPDATE email_messages SET unread = ?, starred = ? WHERE account_id = ? AND provider_message_id = ?').run(
      labelIds.includes('UNREAD') ? 1 : 0,
      labelIds.includes('STARRED') ? 1 : 0,
      accountId,
      id,
    )
    if (changes === 0) return false
    db.prepare('DELETE FROM message_folder_memberships WHERE account_id = ? AND provider_message_id = ?').run(accountId, id)
    const add = db.prepare('INSERT OR IGNORE INTO message_folder_memberships (account_id, provider_message_id, provider_folder_id) VALUES (?, ?, ?)')
    for (const l of labelIds) add.run(accountId, id, l)
    return true
  })()
}

export function deleteMessage(db: Database.Database, accountId: string, id: string): void {
  db.prepare('DELETE FROM email_messages WHERE account_id = ? AND provider_message_id = ?').run(accountId, id)
}

export function saveBody(db: Database.Database, accountId: string, id: string, html: string | null, text: string | null, attachments: AttachmentInfo[]) {
  db.transaction(() => {
    const { changes } = db
      .prepare('UPDATE email_messages SET body_html = ?, body_text = ?, attachment_count = ? WHERE account_id = ? AND provider_message_id = ?')
      .run(html, text, attachments.length, accountId, id)
    if (changes === 0) return // the message was removed meanwhile
    db.prepare('DELETE FROM message_attachments WHERE account_id = ? AND provider_message_id = ?').run(accountId, id)
    const add = db.prepare('INSERT OR IGNORE INTO message_attachments VALUES (?, ?, ?, ?, ?, ?)')
    // The names are the sender's (untrusted) and only ever shown as text; files are written under a derived safe name.
    for (const a of attachments) add.run(accountId, id, a.id, a.filename.slice(0, 500), a.mimeType.slice(0, 200), Math.max(0, Math.trunc(a.size)))
  })()
}
