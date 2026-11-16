// Fake content for the prototype only (example.com addresses, invented senders). Nothing here is real mail.
export type Provider = 'Gmail' | 'OpenInbox'

export interface Account {
  id: string
  email: string
  provider: Provider
  /** 1–10: the brand's account colour tokens (--hm-account-N). */
  color: number
  status: 'connected' | 'auth_expired'
  labels: string[]
}

export interface Mail {
  id: string
  accountId: string
  from: string
  fromEmail: string
  subject: string
  snippet: string
  body: string[]
  /** minutes ago */
  ago: number
  unread: boolean
  starred: boolean
  folder: 'inbox' | 'archive' | 'trash'
  attachments?: string[]
}

export const ACCOUNTS: Account[] = [
  { id: 'a1', email: 'alex@example.com', provider: 'Gmail', color: 1, status: 'connected', labels: ['Receipts', 'Travel'] },
  { id: 'a2', email: 'work@example.com', provider: 'Gmail', color: 2, status: 'connected', labels: ['Projects', 'Clients'] },
  { id: 'a3', email: 'notes@example.com', provider: 'Gmail', color: 3, status: 'auth_expired', labels: ['Reading'] },
  { id: 'a4', email: 'me@example.com', provider: 'OpenInbox', color: 4, status: 'connected', labels: ['Shop'] },
]

const m = (id: string, accountId: string, from: string, fromEmail: string, subject: string, snippet: string, ago: number, over: Partial<Mail> = {}): Mail => ({
  id,
  accountId,
  from,
  fromEmail,
  subject,
  snippet,
  body: [snippet, 'Let me know if anything needs to change on your side.', `Thanks,\n${from}`],
  ago,
  unread: false,
  starred: false,
  folder: 'inbox',
  ...over,
})

export const MAIL: Mail[] = [
  m('m1', 'a4', 'Parcel updates', 'dispatch@example.com', 'Delivery window confirmed', 'Your delivery is scheduled for Thursday, 14:00–16:00. The address on file is unchanged.', 12, { unread: true }),
  m('m2', 'a2', 'R. Chen', 'r.chen@example.com', 'Re: Project notes for review', 'I added the final comments to the shared draft. Two open questions are at the end.', 38, { unread: true, starred: true }),
  m('m3', 'a1', 'Billing desk', 'billing@example.com', 'Your monthly statement is ready', 'The statement for October is available in your account.', 95),
  m('m4', 'a2', 'Sam at Northline', 'sam@example.com', 'Updated delivery address', 'We have updated the address on your open request. No action is needed.', 180, { attachments: ['address-change.pdf'] }),
  m('m5', 'a1', 'Harbor receipts', 'receipts@example.com', 'Receipt · Desk lamp', 'Thank you for your order. Your receipt is attached.', 310, { attachments: ['receipt-4821.pdf'] }),
  m('m6', 'a3', 'Community list', 'list@example.com', 'October reading group', 'The next discussion will be held on 22 October at the library.', 600, { unread: true }),
  m('m7', 'a4', 'Studio Elm', 'hello@example.com', 'Your quote for the shop sign', 'Attached is the quote we discussed, valid for 30 days.', 1440, { attachments: ['quote.pdf'] }),
  m('m8', 'a2', 'Priya N.', 'priya@example.com', 'Kick-off moved to Monday', 'Same time and room. The agenda is unchanged.', 1600, { starred: true }),
  m('m9', 'a1', 'Rail tickets', 'tickets@example.com', 'Your journey on 3 December', 'Seat 42, coach C. Show the QR code at the gate.', 2900),
  m('m10', 'a4', 'Mira', 'mira@example.com', 'Photos from the weekend', 'I put the photos in the shared folder. The one by the lake is my favourite.', 4300, { unread: true }),
  m('m11', 'a2', 'Calendar', 'calendar@example.com', 'Weekly planning · Tuesday 09:30', 'Accepted by 4 people. One person has not replied yet.', 5800),
  m('m12', 'a1', 'Library', 'library@example.com', 'A book you reserved is ready', 'You can pick it up at the front desk until Friday.', 8600),
]

export const ACCENTS = [
  { id: 'harbor', name: 'Harbor', swatch: '#176D70' },
  { id: 'blue', name: 'Blue', swatch: '#1D5FBF' },
  { id: 'indigo', name: 'Indigo', swatch: '#4B4FC2' },
  { id: 'violet', name: 'Violet', swatch: '#7340B5' },
  { id: 'rose', name: 'Rose', swatch: '#B0285A' },
  { id: 'orange', name: 'Orange', swatch: '#A14F00' },
  { id: 'green', name: 'Green', swatch: '#2B6E3A' },
  { id: 'graphite', name: 'Graphite', swatch: '#3E4C55' },
] as const
export type AccentId = (typeof ACCENTS)[number]['id']

export function when(ago: number): string {
  if (ago < 60) return `${ago} min`
  if (ago < 1440) return `${Math.round(ago / 60)} h`
  const days = Math.round(ago / 1440)
  return days === 1 ? 'Yesterday' : `${days} d`
}

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('')
