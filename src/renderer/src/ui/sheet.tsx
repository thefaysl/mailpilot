import { AnimatePresence, motion } from 'framer-motion'
import { X } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import { cn } from './cn'
import { GlassSurface } from './liquid-glass'

/** A modal sheet on glass. Escape or a click outside closes it; focus moves in and goes back where it was. */
export function Sheet({ open, onClose, title, children, wide }: { open: boolean; onClose(): void; title: string; children: ReactNode; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const before = document.activeElement as HTMLElement | null
    if (!box.current?.contains(document.activeElement)) box.current?.focus() // unless a field inside asked for focus
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return onClose()
      // Keep Tab inside the sheet (it is modal).
      if (e.key !== 'Tab' || !box.current) return
      const items = [...box.current.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')].filter((el) => !el.hasAttribute('disabled'))
      const first = items[0]
      const last = items[items.length - 1]
      if (!first || !last) return e.preventDefault()
      const at = document.activeElement
      if (e.shiftKey && (at === first || at === box.current)) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && (at === last || !box.current.contains(at))) {
        e.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', k)
    return () => {
      window.removeEventListener('keydown', k)
      before?.focus()
    }
  }, [open, onClose])
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-40 grid place-items-center p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <div aria-hidden onClick={onClose} className="absolute inset-0 bg-black/25 backdrop-blur-[2px]" />
          <motion.div
            ref={box}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={title}
            initial={{ y: 14, scale: 0.98 }}
            animate={{ y: 0, scale: 1 }}
            exit={{ y: 8, scale: 0.98 }}
            className={cn('relative w-full outline-none', wide ? 'max-w-2xl' : 'max-w-md')}
          >
            <GlassSurface edge={20} className="overflow-hidden rounded-2xl">
              <div className="flex items-center justify-between border-b border-black/5 px-5 py-3.5 dark:border-white/5">
                <h2 className="text-[15px] font-semibold">{title}</h2>
                <button type="button" onClick={onClose} aria-label="Close" className="grid size-7 place-items-center rounded-md text-text-secondary hover:bg-panel">
                  <X className="size-4" />
                </button>
              </div>
              <div className="max-h-[80vh] overflow-y-auto">{children}</div>
            </GlassSurface>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string; icon?: ReactNode }[]; onChange(v: T): void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="grid auto-cols-fr grid-flow-col gap-1 rounded-lg bg-panel p-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className="flex h-7 items-center justify-center gap-1.5 rounded-md text-[13px] text-text-secondary transition-colors aria-checked:bg-surface aria-checked:font-medium aria-checked:text-text-primary aria-checked:shadow-sm dark:aria-checked:bg-white/15"
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <p className="mb-2 text-[13px] font-medium">{label}</p>
      {children}
      {hint && <p className="mt-2 text-[12px] leading-snug text-text-muted">{hint}</p>}
    </div>
  )
}
