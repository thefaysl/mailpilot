// Message actions as Gmail label changes. Gmail answers with the message's labels after the change; callers update
// their cache from that answer only, never before it (no optimistic state).
import type { GmailChanged, GmailClient } from './client'

export type GmailAction = 'read' | 'unread' | 'star' | 'unstar' | 'archive' | 'trash' | 'untrash'

const LABEL_CHANGES: Record<Exclude<GmailAction, 'trash' | 'untrash'>, [add: string[], remove: string[]]> = {
  read: [[], ['UNREAD']],
  unread: [['UNREAD'], []],
  star: [['STARRED'], []],
  unstar: [[], ['STARRED']],
  archive: [[], ['INBOX']],
}

export function performAction(client: GmailClient, id: string, action: GmailAction): Promise<GmailChanged> {
  if (action === 'trash') return client.trash(id)
  if (action === 'untrash') return client.untrash(id)
  const [add, remove] = LABEL_CHANGES[action]
  return client.modify(id, add, remove)
}
