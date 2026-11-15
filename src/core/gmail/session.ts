// Gmail as a MailSession (the provider contract in ../provider.ts).
import type { MailSession } from '../provider'
import { performAction } from './actions'
import type { GmailClient } from './client'
import { extractBody } from './parse'
import { syncGmail } from './sync'

export function gmailSession(client: GmailClient): MailSession {
  return {
    sync: (store) => syncGmail(client, store),
    body: async (id) => {
      const b = extractBody(await client.full(id))
      return { html: b.html, text: b.text, attachmentCount: b.attachments.length }
    },
    act: async (id, action) => (await performAction(client, id, action)).labelIds,
  }
}
