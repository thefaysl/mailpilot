// Command palette. Adapted from "Command Palette" by vovalopuh13 on 21st.dev
// (https://21st.dev/@vovalopuh13/components/command-palette): fuzzy search, groups, combobox/listbox semantics and the
// keyboard model are kept. Changes: colours follow the app accent (was hard-coded amber), the parent can open and close
// it (⌘K, toolbar button, shortcuts), the trigger button is optional, the demo data is removed.
import * as React from "react"
import { AnimatePresence, motion, useMotionTemplate, useMotionValue, useReducedMotion, useSpring, useTransform } from "framer-motion"
import { ArrowDown, ArrowUp, Command, CornerDownLeft, Search } from "lucide-react"
import { cn } from "@/lib/utils"

export interface CommandItem {
  id: string
  group: string
  title: string
  subtitle?: string
  icon?: React.ReactNode
  keywords?: string
  shortcut?: string
  preview?: { description: string; details?: [string, string][] }
  onSelect?: () => void
}

export interface CommandPaletteProps {
  items: CommandItem[]
  placeholder?: string
  /** Start with the palette open. */
  defaultOpen?: boolean
  triggerLabel?: string
  className?: string
  /** Controlled open state (the app opens it from several places). */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  showTrigger?: boolean
}

const ACCENT = "var(--hm-accent)"
const GRADIENT = `linear-gradient(120deg, ${ACCENT}, color-mix(in oklab, ${ACCENT} 72%, white))`

/** Subsequence match. Returns the matched indexes and a score (lower is better), or null. */
function fuzzy(text: string, q: string): { idx: number[]; score: number } | null {
  if (!q) return { idx: [], score: 0 }
  const t = text.toLowerCase(), s = q.toLowerCase()
  const at = t.indexOf(s)
  if (at >= 0) return { idx: Array.from({ length: s.length }, (_, i) => at + i), score: at * 0.5 }
  const idx: number[] = []
  let j = 0
  for (let i = 0; i < t.length && j < s.length; i++) if (t[i] === s[j]) { idx.push(i); j++ }
  if (j < s.length) return null
  return { idx, score: 20 + idx[idx.length - 1]! - idx[0]! }
}
function Lit({ text, idx }: { text: string; idx: number[] }) {
  if (!idx.length) return <>{text}</>
  const set = new Set(idx)
  return <>{Array.from(text).map((c, i) => (set.has(i) ? <span key={i} className="font-semibold text-primary underline decoration-primary decoration-2 underline-offset-[3px]">{c}</span> : c))}</>
}

function KeyCap({ children, down, label }: { children: React.ReactNode; down: boolean; label?: string }) {
  return (
    <motion.kbd aria-label={label} animate={{ y: down ? 2 : 0, boxShadow: down ? "0 0 0 rgba(0,0,0,0)" : "0 2px 0 var(--border)" }} transition={{ duration: 0.08 }}
      className="grid h-6 min-w-6 place-items-center rounded-md border border-border bg-background px-1.5 text-[11px] font-medium text-muted-foreground">{children}</motion.kbd>
  )
}

export function CommandPalette({ items, placeholder = "Type a command or search", defaultOpen = false, triggerLabel = "Search", className, open: openProp, onOpenChange, showTrigger = true }: CommandPaletteProps) {
  const reduce = !!useReducedMotion()
  const uid = React.useId()
  const [openState, setOpenState] = React.useState(defaultOpen)
  const open = openProp ?? openState
  const setOpen = React.useCallback((next: boolean | ((o: boolean) => boolean)) => {
    const v = typeof next === "function" ? next(open) : next
    setOpenState(v)
    onOpenChange?.(v)
  }, [open, onOpenChange])
  const [q, setQ] = React.useState("")
  const [active, setActive] = React.useState(0)
  const [pressed, setPressed] = React.useState<string | null>(null)
  const trigger = React.useRef<HTMLButtonElement>(null)
  const input = React.useRef<HTMLInputElement>(null)
  const listRef = React.useRef<HTMLUListElement>(null)

  const results = React.useMemo(() => {
    const scored = items.map((it) => {
      const a = fuzzy(it.title, q), b = q ? fuzzy(`${it.subtitle ?? ""} ${it.keywords ?? ""} ${it.group}`, q) : null
      if (!a && !b) return null
      return { it, idx: a?.idx ?? [], score: a ? a.score : 60 + (b?.score ?? 0) }
    }).filter(Boolean) as { it: CommandItem; idx: number[]; score: number }[]
    if (q) scored.sort((x, y) => x.score - y.score)
    const groups: { name: string; rows: typeof scored }[] = []
    for (const r of scored) {
      let g = groups.find((x) => x.name === r.it.group)
      if (!g) { g = { name: r.it.group, rows: [] }; groups.push(g) }
      g.rows.push(r)
    }
    return groups
  }, [items, q])
  const flat = results.flatMap((g) => g.rows)
  const cur = flat[Math.min(active, flat.length - 1)]

  const close = React.useCallback(() => { setOpen(false); setQ(""); setActive(0); setTimeout(() => trigger.current?.focus(), 0) }, [setOpen])
  React.useEffect(() => {
    const h = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setOpen((o) => !o) } }
    window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h)
  }, [setOpen])
  React.useEffect(() => { if (open) setTimeout(() => input.current?.focus(), 30) }, [open])
  React.useEffect(() => { setActive(0) }, [q])
  React.useEffect(() => { listRef.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" }) }, [active])

  const run = (it?: CommandItem) => { if (!it) return; it.onSelect?.(); close() }
  const onKey = (e: React.KeyboardEvent) => {
    const n = flat.length
    const flash = (k: string) => { setPressed(k); setTimeout(() => setPressed(null), 140) }
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => (a + 1) % Math.max(1, n)); flash("down") }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => (a - 1 + n) % Math.max(1, n)); flash("up") }
    else if (e.key === "Home") { e.preventDefault(); setActive(0) } else if (e.key === "End") { e.preventDefault(); setActive(Math.max(0, n - 1)) }
    else if (e.key === "Enter") { e.preventDefault(); flash("enter"); run(cur?.it) }
    else if (e.key === "Escape") { e.preventDefault(); close() }
    else if (e.key === "Tab") { e.preventDefault(); input.current?.focus() }
  }

  // light that follows the cursor and a slight tilt on the preview
  const px = useMotionValue(-300), py = useMotionValue(-300)
  const glow = useMotionTemplate`radial-gradient(280px circle at ${px}px ${py}px, color-mix(in oklab, ${ACCENT} 14%, transparent), transparent 70%)`
  const tx = useMotionValue(0.5), ty = useMotionValue(0.5)
  const rX = useSpring(useTransform(ty, [0, 1], [8, -8]), { stiffness: 140, damping: 16 }), rY = useSpring(useTransform(tx, [0, 1], [-10, 10]), { stiffness: 140, damping: 16 })
  let counter = -1

  return (
    <div className={className}>
      {showTrigger && <button ref={trigger} type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-expanded={open}
        className="group inline-flex min-h-11 items-center gap-3 rounded-xl border border-border bg-card px-3.5 text-sm text-muted-foreground shadow-sm outline-none transition-colors hover:border-primary/50 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        <Search className="size-4" aria-hidden /> {triggerLabel}
        <span className="ml-6 flex gap-1" aria-hidden><KeyCap down={false}><Command className="size-3" /></KeyCap><KeyCap down={false}>K</KeyCap></span>
      </button>}

      <AnimatePresence>
        {open && (
          <motion.div className="fixed inset-0 z-50 grid place-items-start justify-items-center px-4 pt-[9vh]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }}>
            <motion.div aria-hidden onClick={close} className="absolute inset-0 bg-background/70 backdrop-blur-md" />
            <motion.div role="dialog" aria-modal="true" aria-label="Command palette" onKeyDown={onKey}
              onPointerMove={(e) => { const b = e.currentTarget.getBoundingClientRect(); px.set(e.clientX - b.left); py.set(e.clientY - b.top) }}
              initial={{ opacity: 0, scale: reduce ? 1 : 0.9, y: reduce ? 0 : -24, rotateX: reduce ? 0 : 12 }} animate={{ opacity: 1, scale: 1, y: 0, rotateX: 0 }} exit={{ opacity: 0, scale: reduce ? 1 : 0.96, y: reduce ? 0 : -10 }}
              transition={reduce ? { duration: 0.1 } : { type: "spring", stiffness: 380, damping: 26 }} style={{ transformPerspective: 1000 }}
              className="relative w-full max-w-2xl overflow-hidden rounded-2xl border border-border bg-card text-foreground shadow-[0_50px_100px_-30px_rgba(0,0,0,0.6),0_0_0_1px_color-mix(in_oklab,var(--primary)_10%,transparent)]">
              {!reduce && <motion.div aria-hidden className="pointer-events-none absolute inset-0" style={{ background: glow }} />}
              <div className="relative flex items-center gap-3 border-b border-border px-4">
                <Search className="size-5 text-primary" aria-hidden />
                <input ref={input} role="combobox" aria-expanded="true" aria-controls={`${uid}-l`} aria-activedescendant={cur ? `${uid}-o-${cur.it.id}` : undefined} aria-label="Search commands"
                  value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} autoComplete="off" spellCheck={false}
                  className="h-14 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground" />
                <kbd className="rounded-md border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">Esc</kbd>
                <motion.span aria-hidden className="absolute bottom-0 left-0 h-0.5" style={{ background: GRADIENT }} animate={{ width: q ? ["0%", "100%"] : "0%", opacity: q ? 1 : 0 }} transition={{ duration: 0.6 }} key={q.length} />
              </div>

              <div className="relative grid sm:grid-cols-[1.15fr_1fr]">
                <ul ref={listRef} role="listbox" id={`${uid}-l`} aria-label="Results" className="max-h-[22rem] overflow-y-auto p-2">
                  {flat.length === 0 && <li className="grid h-40 place-items-center px-6 text-center text-sm text-muted-foreground">Nothing matches “{q}”. Try fewer letters.</li>}
                  {results.map((g) => (
                    <li key={g.name} role="presentation">
                      <p className="sticky top-0 z-10 bg-card/90 px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground backdrop-blur">{g.name}</p>
                      <ul role="group" aria-label={g.name}>
                        {g.rows.map(({ it, idx }) => {
                          counter++
                          const i = counter, on = i === active
                          return (
                            <motion.li key={it.id} id={`${uid}-o-${it.id}`} data-i={i} role="option" aria-selected={on} onMouseMove={() => setActive(i)} onClick={() => run(it)}
                              initial={{ opacity: 0, x: reduce ? 0 : -14 }} animate={{ opacity: 1, x: 0 }} transition={{ type: "spring", stiffness: 400, damping: 28, delay: reduce ? 0 : Math.min(i, 8) * 0.02 }}
                              className="relative flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-3 text-sm">
                              {on && <motion.span layoutId={`${uid}-pill`} transition={{ type: "spring", stiffness: 500, damping: 36 }} className="absolute inset-0 rounded-xl bg-muted ring-1 ring-primary/30" />}
                              {on && <motion.span layoutId={`${uid}-bar`} transition={{ type: "spring", stiffness: 500, damping: 36 }} className="absolute inset-y-2 left-0 w-1 rounded-full" style={{ background: GRADIENT }} />}
                              <span className={cn("relative grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-background transition-colors", on && "border-transparent text-primary-foreground")} style={on ? { background: GRADIENT } : undefined}>{it.icon}</span>
                              <span className="relative min-w-0 flex-1"><span className="block truncate"><Lit text={it.title} idx={idx} /></span>{it.subtitle && <span className="block truncate text-xs text-muted-foreground">{it.subtitle}</span>}</span>
                              {it.shortcut && <kbd className="relative rounded-md border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">{it.shortcut}</kbd>}
                            </motion.li>
                          )
                        })}
                      </ul>
                    </li>
                  ))}
                </ul>

                <div className="relative hidden border-l border-border p-4 sm:block" onPointerMove={(e) => { const b = e.currentTarget.getBoundingClientRect(); tx.set((e.clientX - b.left) / b.width); ty.set((e.clientY - b.top) / b.height) }} onPointerLeave={() => { tx.set(0.5); ty.set(0.5) }} style={{ perspective: 800 }}>
                  <AnimatePresence mode="wait" initial={false}>
                    {cur && (
                      <motion.div key={cur.it.id} initial={{ opacity: 0, y: reduce ? 0 : 14, filter: reduce ? "none" : "blur(6px)" }} animate={{ opacity: 1, y: 0, filter: "blur(0px)" }} exit={{ opacity: 0, y: reduce ? 0 : -8 }} transition={{ duration: 0.2 }}>
                        <motion.div style={{ rotateX: reduce ? 0 : rX, rotateY: reduce ? 0 : rY, transformStyle: "preserve-3d", background: GRADIENT }}
                          className="relative grid h-28 place-items-center overflow-hidden rounded-2xl text-primary-foreground shadow-[0_20px_40px_-18px_color-mix(in_oklab,var(--hm-accent)_60%,transparent)]">
                          <span aria-hidden className="absolute -left-6 -top-8 size-28 rounded-full bg-white/30 blur-2xl" />
                          <span className="relative scale-[1.9]" style={{ transform: "translateZ(30px) scale(1.9)" }}>{cur.it.icon}</span>
                        </motion.div>
                        <h3 className="mt-3 text-base font-semibold">{cur.it.title}</h3>
                        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{cur.it.preview?.description ?? cur.it.subtitle ?? "Press Enter to run."}</p>
                        {cur.it.preview?.details && (
                          <dl className="mt-3 space-y-1.5 text-xs">
                            {cur.it.preview.details.map(([k, v], i) => (
                              <motion.div key={k} initial={{ opacity: 0, x: 8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.08 + i * 0.05 }} className="flex justify-between gap-3 border-b border-border/60 pb-1.5">
                                <dt className="text-muted-foreground">{k}</dt><dd className="font-medium">{v}</dd>
                              </motion.div>
                            ))}
                          </dl>
                        )}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>

              <div className="relative flex items-center justify-between border-t border-border px-4 py-2.5 text-xs text-muted-foreground">
                <span aria-live="polite">{flat.length} {flat.length === 1 ? "result" : "results"}</span>
                <span className="flex items-center gap-3" aria-hidden>
                  <span className="flex items-center gap-1"><KeyCap down={pressed === "up"}><ArrowUp className="size-3" /></KeyCap><KeyCap down={pressed === "down"}><ArrowDown className="size-3" /></KeyCap>move</span>
                  <span className="flex items-center gap-1"><KeyCap down={pressed === "enter"}><CornerDownLeft className="size-3" /></KeyCap>open</span>
                </span>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
