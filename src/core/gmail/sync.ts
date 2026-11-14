// Gmail sync: bounded initial download, then history-based incremental sync. Expired history → download
// again and replace the account's cache. Every write goes through store.apply() in one transaction together
// with the new cursor, so a crash or error before apply() leaves the previous state and cursor intact.
import { GmailError, type GmailClient, type GmailLabel } from './client'
import { toRecord, type MessageRecord } from './parse'

export interface Changes {
  labels: GmailLabel[]
  upserts: MessageRecord[]
  deletes: string[]
  cursor: string
  /** Drop this account's cached messages first (expired-history resync), in the same transaction. */
  replace?: boolean
}

export interface SyncStore {
  cursor(): string | null
  /** Must apply all changes and the cursor atomically. Upserts are idempotent by message id. */
  apply(changes: Changes): void
}

export interface SyncResult {
  kind: 'initial' | 'incremental' | 'resync'
  upserted: number
  deleted: number
}

export const INITIAL_LIMIT = 300

async function pool<T, R>(items: T[], size: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker))
  return out
}

/** Fetches metadata for ids; messages deleted in the meantime (404) are reported as gone. */
async function fetchRecords(client: GmailClient, ids: string[]): Promise<{ records: MessageRecord[]; gone: string[] }> {
  const gone: string[] = []
  const results = await pool(ids, 5, async (id) => {
    try {
      return toRecord(await client.metadata(id))
    } catch (e) {
      if (e instanceof GmailError && e.code === 'not_found') {
        gone.push(id)
        return null
      }
      throw e
    }
  })
  return { records: results.filter((r): r is MessageRecord => r !== null), gone }
}

async function initial(client: GmailClient, store: SyncStore, limit: number, replace = false): Promise<number> {
  // Take the cursor first: anything changing while we download is replayed by the next incremental sync.
  const { historyId } = await client.profile()
  const labels = await client.labels()
  const ids: string[] = []
  let page: string | undefined
  do {
    const res = await client.listMessages(page, Math.min(500, limit - ids.length))
    ids.push(...res.messages.map((m) => m.id))
    page = res.nextPageToken
  } while (page && ids.length < limit)
  const { records } = await fetchRecords(client, ids.slice(0, limit))
  store.apply({ labels, upserts: records, deletes: [], cursor: historyId, replace })
  return records.length
}

export async function syncGmail(client: GmailClient, store: SyncStore, limit = INITIAL_LIMIT): Promise<SyncResult> {
  const cursor = store.cursor()
  if (cursor === null) return { kind: 'initial', upserted: await initial(client, store, limit), deleted: 0 }

  const touched = new Set<string>()
  const deleted = new Set<string>()
  let next: string
  let page: string | undefined
  try {
    do {
      const res = await client.history(cursor, page)
      for (const h of res.history) {
        for (const m of [...(h.messages ?? []), ...[h.messagesAdded, h.labelsAdded, h.labelsRemoved].flatMap((l) => (l ?? []).map((x) => x.message))]) {
          touched.add(m.id)
        }
        for (const d of h.messagesDeleted ?? []) deleted.add(d.message.id)
      }
      next = res.historyId
      page = res.nextPageToken
    } while (page)
  } catch (e) {
    if (e instanceof GmailError && e.code === 'not_found') {
      // History expired (Gmail keeps roughly a week): download again; the old cache stays until that succeeds.
      return { kind: 'resync', upserted: await initial(client, store, limit, true), deleted: 0 }
    }
    throw e
  }

  for (const id of deleted) touched.delete(id)
  const { records, gone } = await fetchRecords(client, [...touched])
  const deletes = [...deleted, ...gone]
  store.apply({ labels: await client.labels(), upserts: records, deletes, cursor: next })
  return { kind: 'incremental', upserted: records.length, deleted: deletes.length }
}
