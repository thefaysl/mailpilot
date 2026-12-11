// Gmail as a MailSession (the provider contract in ../provider.ts).
import { SendError, base64Url, buildMime, refused } from '../compose'
import { errorCode, type MailSession } from '../provider'
import { performAction } from './actions'
import { GmailError, type GmailClient } from './client'
import { bytesOf, extractBody, findAttachment, header } from './parse'
import { syncGmail } from './sync'

/** `email` is the account's own address: the From of what it sends. */
export function gmailSession(client: GmailClient, email = ''): MailSession {
  return {
    sync: (store) => syncGmail(client, store),
    body: async (id) => {
      const b = extractBody(await client.full(id))
      return { html: b.html, text: b.text, attachments: b.attachments }
    },
    act: async (id, action) => (await performAction(client, id, action)).labelIds,
    attachment: async (id, attachmentId) => {
      const part = findAttachment(await client.full(id), attachmentId)
      if (!part) throw new GmailError('not_found')
      // Small attachments come inline; larger ones behind a token that is only valid right after this fetch.
      const data = part.body?.data ?? (part.body?.attachmentId ? (await client.attachment(id, part.body.attachmentId)).data : null)
      if (data === null) throw new GmailError('not_found')
      return { filename: part.filename || 'attachment', mimeType: part.mimeType, data: bytesOf(data) }
    },
    send: async (m) => {
      let threadId: string | undefined
      let inReplyTo = ''
      let references = ''
      try {
        // Nothing has been sent yet: any failure here is a plain refusal. Getting the token first means an expired
        // sign-in fails here, not inside the send request where it could not be told apart from a dropped answer.
        await client.ready()
        if (m.replyTo) {
          const parent = await client.threading(m.replyTo)
          threadId = parent.threadId
          inReplyTo = header(parent.payload, 'Message-ID')
          references = header(parent.payload, 'References')
        }
      } catch (e) {
        if (errorCode(e) === undefined) throw e // not a provider answer (e.g. the app's own sign-in error): the caller knows it
        throw new SendError(errorCode(e)!, false)
      }
      const raw = base64Url(buildMime({ ...m, from: { name: '', address: email }, inReplyTo, references }))
      try {
        return { id: (await client.send(raw, threadId)).id }
      } catch (e) {
        // A 4xx answer is a refusal. A dropped connection, a 5xx or an unreadable answer may still have been a send.
        throw new SendError(errorCode(e) ?? 'error', !refused(errorCode(e)))
      }
    },
  }
}
