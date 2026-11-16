import { AlertTriangle, Send, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { PROVIDER_NAMES, type AccountSummary, type DraftInput, type OutboxItem, type SendOutcome } from '../../shared/api'
import { cn } from './ui/cn'
import { Dot } from './ui/dot'
import { Sheet } from './ui/sheet'

/** The provider refused the message: nothing went out, so sending again is safe. */
const FAILED: Record<string, string> = {
  unauthorized: 'Sign-in expired. Reconnect the account (Accounts), then send again. Nothing was sent.',
  insufficient_scope: 'Harbor Mail needs permission to send: reconnect this Gmail account in Accounts. Nothing was sent.',
  rate_limited: 'The mail server asked us to slow down. Nothing was sent; try again in a moment.',
  cannot_send: 'This mailbox is read-only: it cannot send mail. Choose another From account.',
  delivery_failed: 'OpenInbox could not hand the message to its mail service. Nothing was sent.',
  not_found: 'The message you are answering no longer exists on the server. Nothing was sent.',
  interrupted: 'Harbor Mail quit before this was sent. Nothing was sent.',
  network: 'Offline. Nothing was sent.',
}
const REFUSED: Record<Extract<SendOutcome, { ok: false }>['error'], string> = {
  bad_recipients: 'One of the addresses is not valid. Check To, Cc and Bcc.',
  no_recipients: 'Add at least one recipient.',
  no_account: 'Choose which account sends this message.',
  busy: 'This message is already being sent.',
  not_found: 'This draft no longer exists.',
}

export const isEditable = (i: Pick<OutboxItem, 'state'>) => i.state === 'draft' || i.state === 'failed' || i.state === 'unknown'

/** One line for a message that did not end as sent. */
export function problemText(item: Pick<OutboxItem, 'state' | 'error'>, provider: string): string | null {
  if (item.state === 'failed') return FAILED[item.error ?? ''] ?? 'The mail server refused the message. Nothing was sent.'
  if (item.state === 'unknown') return `Harbor Mail could not confirm that this was sent. It may have been delivered: check Sent in ${provider} before sending again.`
  return null
}

interface Props {
  /** What to start from: a new, reply, forward or saved draft. null = closed. */
  initial: DraftInput | OutboxItem | null
  accounts: AccountSummary[]
  dotOf(accountId: string): string
  onClose(): void
  /** The provider confirmed the message (never called before that). */
  onSent(item: OutboxItem): void
  /** A draft was saved or deleted. */
  onChange(): void
}

export function Compose({ initial, accounts, dotOf, onClose, onSent, onChange }: Props) {
  return (
    <Sheet open={initial !== null} onClose={onClose} title={initial && 'state' in initial ? 'Draft' : initial?.replyTo ? 'Reply' : 'New message'} wide>
      {initial && <Form key={initial.id ?? 'new'} initial={initial} accounts={accounts} dotOf={dotOf} onClose={onClose} onSent={onSent} onChange={onChange} />}
    </Sheet>
  )
}

function Form({ initial, accounts, dotOf, onClose, onSent, onChange }: Props & { initial: DraftInput | OutboxItem }) {
  const usable = accounts.filter((a) => a.status === 'connected')
  const [d, setD] = useState<DraftInput>(() => ({
    id: initial.id,
    accountId: usable.some((a) => a.id === initial.accountId) ? initial.accountId : (usable[0]?.id ?? null),
    to: initial.to,
    cc: initial.cc,
    bcc: initial.bcc,
    subject: initial.subject,
    body: initial.body,
    replyTo: initial.replyTo,
  }))
  const [showCc, setShowCc] = useState(Boolean(initial.cc || initial.bcc))
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'sending'>('idle')
  const [problem, setProblem] = useState<{ text: string; unknown: boolean } | null>(() => {
    const text = 'state' in initial ? problemText(initial, providerOf(accounts, initial.accountId)) : null
    return text ? { text, unknown: (initial as OutboxItem).state === 'unknown' } : null
  })
  const [dirty, setDirty] = useState(false)
  // The newest fields and id for the save that runs after typing stops, and for the one on close.
  const latest = useRef(d)
  latest.current = d
  const saving = useRef<Promise<string | null>>(Promise.resolve(d.id))
  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const from = accounts.find((a) => a.id === d.accountId)
  const provider = providerOf(accounts, d.accountId)
  const sending = status === 'sending'

  useEffect(() => {
    // A reply starts with the cursor above the quoted text.
    if (initial.replyTo && initial.to) {
      bodyRef.current?.focus()
      bodyRef.current?.setSelectionRange(0, 0)
    }
  }, [initial])

  /** Saves the current fields (one save at a time, in order) and resolves with the draft's id. */
  const save = useCallback((): Promise<string | null> => {
    saving.current = saving.current.then(async (id) => {
      try {
        const saved = await window.mailpilot.saveDraft({ ...latest.current, id })
        if (saved) onChange()
        return saved?.id ?? id
      } catch {
        return id
      }
    })
    return saving.current
  }, [onChange])

  useEffect(() => {
    if (!dirty || sending) return
    setStatus('saving')
    const t = setTimeout(() => {
      void save().then((id) => {
        setD((prev) => (prev.id === id ? prev : { ...prev, id }))
        setStatus('saved')
      })
      setDirty(false)
    }, 700)
    return () => clearTimeout(t)
  }, [d, dirty, sending, save])

  const set = (patch: Partial<DraftInput>) => {
    setD((prev) => ({ ...prev, ...patch }))
    setDirty(true)
  }
  const empty = !d.to.trim() && !d.cc.trim() && !d.bcc.trim() && !d.subject.trim() && !d.body.trim()

  // However the sheet closes (button, Escape, a click outside), text typed since the last save is kept as a draft.
  const unsaved = useRef(false)
  unsaved.current = dirty && !empty
  const discarded = useRef(false)
  useEffect(
    () => () => {
      if (unsaved.current && !discarded.current) void save()
    },
    [save],
  )

  async function discard() {
    discarded.current = true
    const id = await saving.current
    if (id) {
      await window.mailpilot.deleteDraft(id).catch(() => false)
      onChange()
    }
    onClose()
  }

  async function send() {
    if (sending) return
    if (problem?.unknown && !window.confirm('This message may already have been delivered. Send it again anyway?')) return
    setStatus('sending')
    setProblem(null)
    setDirty(false)
    const id = await save()
    let outcome: SendOutcome
    try {
      outcome = id ? await window.mailpilot.sendDraft(id) : { ok: false, error: 'not_found' }
    } catch {
      // The app's own backend did not answer; it records what really happened, shown in Drafts.
      setStatus('idle')
      setProblem({ text: 'Harbor Mail could not confirm that this was sent. Check Drafts and your Sent mail before sending again.', unknown: true })
      onChange()
      return
    }
    setD((prev) => ({ ...prev, id }))
    onChange()
    if (!outcome.ok) {
      setStatus('idle')
      return setProblem({ text: REFUSED[outcome.error], unknown: false })
    }
    // "Sent" is shown only for a message the provider confirmed with an id.
    if (outcome.item.state === 'sent') return onSent(outcome.item)
    setStatus('idle')
    setProblem({ text: problemText(outcome.item, provider) ?? 'The message was not sent.', unknown: outcome.item.state === 'unknown' })
  }

  const field = 'h-10 min-w-0 flex-1 border-b border-border bg-transparent text-[13.5px] outline-none placeholder:text-text-muted focus:border-accent disabled:opacity-60'
  const label = 'w-14 shrink-0 text-[13px] text-text-muted'
  return (
    <form
      data-testid="compose"
      className="px-5 pb-4 pt-2"
      onSubmit={(e) => {
        e.preventDefault()
        void send()
      }}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void send()
      }}
    >
      <label className="flex items-center gap-3">
        <span className={label}>From</span>
        <span className="flex min-w-0 flex-1 items-center gap-2 border-b border-border">
          {from && <Dot className={dotOf(from.id)} />}
          <select
            data-testid="compose-from"
            aria-label="From account"
            value={d.accountId ?? ''}
            disabled={sending || Boolean(d.replyTo)}
            title={d.replyTo ? 'A reply is sent from the account that received the message' : undefined}
            onChange={(e) => set({ accountId: e.target.value || null })}
            className="h-10 min-w-0 flex-1 bg-transparent text-[13.5px] outline-none disabled:opacity-80"
          >
            {usable.length === 0 && <option value="">No connected account</option>}
            {usable.map((a) => (
              <option key={a.id} value={a.id}>
                {a.email} · {PROVIDER_NAMES[a.provider]}
              </option>
            ))}
          </select>
        </span>
      </label>
      <label className="flex items-center gap-3">
        <span className={label}>To</span>
        <input name="to" autoFocus={!initial.to} disabled={sending} value={d.to} onChange={(e) => set({ to: e.target.value })} placeholder="name@example.com, …" spellCheck={false} autoComplete="off" className={field} />
        {!showCc && (
          <button type="button" onClick={() => setShowCc(true)} className="rounded-md px-1.5 py-0.5 text-[12.5px] text-text-secondary hover:bg-panel">
            Cc / Bcc
          </button>
        )}
      </label>
      {showCc && (
        <>
          <label className="flex items-center gap-3">
            <span className={label}>Cc</span>
            <input name="cc" disabled={sending} value={d.cc} onChange={(e) => set({ cc: e.target.value })} spellCheck={false} autoComplete="off" className={field} />
          </label>
          <label className="flex items-center gap-3">
            <span className={label}>Bcc</span>
            <input name="bcc" disabled={sending} value={d.bcc} onChange={(e) => set({ bcc: e.target.value })} spellCheck={false} autoComplete="off" className={field} />
          </label>
        </>
      )}
      <label className="flex items-center gap-3">
        <span className={label}>Subject</span>
        <input name="subject" disabled={sending} value={d.subject} onChange={(e) => set({ subject: e.target.value })} maxLength={900} className={field} />
      </label>
      <textarea
        ref={bodyRef}
        name="body"
        aria-label="Message"
        disabled={sending}
        value={d.body}
        onChange={(e) => set({ body: e.target.value })}
        placeholder="Write your message…"
        className="mt-3 h-[34vh] min-h-32 w-full resize-none bg-transparent text-[14px] leading-relaxed outline-none placeholder:text-text-muted disabled:opacity-60"
      />
      {problem && (
        <p role="alert" data-testid="compose-problem" className={cn('mb-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-[13px]', problem.unknown ? 'border-warning/30 bg-warning/10 text-text-primary' : 'border-danger/30 bg-danger/10 text-danger')}>
          <AlertTriangle aria-hidden className={cn('mt-0.5 size-4 shrink-0', problem.unknown && 'text-warning')} />
          {problem.text}
        </p>
      )}
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => void discard()} disabled={sending} title="Delete this draft" className="flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-text-secondary hover:bg-panel disabled:opacity-50">
          <Trash2 aria-hidden className="size-4" /> Discard
        </button>
        <span aria-live="polite" data-testid="compose-status" className="ml-auto truncate text-[12.5px] text-text-muted">
          {sending ? `Sending with ${provider}…` : status === 'saving' ? 'Saving…' : status === 'saved' ? 'Draft saved on this Mac' : ''}
        </span>
        <button type="button" onClick={onClose} disabled={sending} className="h-9 rounded-lg border border-border px-3 text-[13px] font-medium hover:bg-panel disabled:opacity-50">
          {empty ? 'Close' : 'Save & close'}
        </button>
        <button type="submit" disabled={sending || !from} title="Send (⌘Enter)" className="flex h-9 items-center gap-2 rounded-lg bg-accent px-4 text-[13px] font-semibold text-accent-foreground hover:opacity-90 disabled:opacity-60">
          <Send aria-hidden className="size-4" /> {problem?.unknown ? 'Send again' : 'Send'}
        </button>
      </div>
      <p className="mt-3 text-[12px] text-text-muted">
        {from ? `Sends from ${from.email} through ${provider}. It shows as sent only after ${provider} confirms. Plain text; attachments cannot be added yet.` : 'Connect an account to send mail.'}
      </p>
    </form>
  )
}

function providerOf(accounts: AccountSummary[], id: string | null): string {
  const a = accounts.find((x) => x.id === id)
  return a ? PROVIDER_NAMES[a.provider] : 'the mail server'
}
