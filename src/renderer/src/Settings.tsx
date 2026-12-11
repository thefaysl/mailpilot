import { Moon, Sun } from 'lucide-react'
import { ACCENTS, type Appearance, type useAppearance } from './appearance'
import { Field, Segmented, Sheet } from './ui/sheet'

export function AppearanceSheet({ open, onClose, ap }: { open: boolean; onClose(): void; ap: ReturnType<typeof useAppearance> }) {
  return (
    <Sheet open={open} onClose={onClose} title="Appearance">
      <div className="space-y-5 px-5 py-5">
        <Field label="Theme">
          <Segmented<Appearance['theme']>
            label="Theme"
            value={ap.theme}
            onChange={(v) => ap.set('theme', v)}
            options={[
              { value: 'system', label: 'System' },
              { value: 'light', label: 'Light', icon: <Sun className="size-3.5" /> },
              { value: 'dark', label: 'Dark', icon: <Moon className="size-3.5" /> },
            ]}
          />
        </Field>
        <Field label="Accent colour" hint="Buttons, selection, links and focus rings. Every colour stays readable in light and dark.">
          <div role="radiogroup" aria-label="Accent colour" className="flex flex-wrap gap-2.5">
            {ACCENTS.map((x) => (
              <button
                key={x.id}
                type="button"
                role="radio"
                aria-checked={ap.accent === x.id}
                aria-label={x.name}
                title={x.name}
                onClick={() => ap.set('accent', x.id)}
                className="grid size-8 place-items-center rounded-full ring-offset-2 ring-offset-surface aria-checked:ring-2 aria-checked:ring-text-primary"
              >
                <span className={`size-6 rounded-full shadow-inner ${x.swatch}`} />
              </button>
            ))}
          </div>
        </Field>
        <Field label="Liquid glass" hint="Translucent sidebar and toolbars. Turn it off for solid surfaces (macOS Reduce transparency also does this).">
          <Segmented<Appearance['glass']> label="Liquid glass" value={ap.glass} onChange={(v) => ap.set('glass', v)} options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]} />
        </Field>
        <Field label="Density">
          <Segmented<Appearance['density']>
            label="Density"
            value={ap.density}
            onChange={(v) => ap.set('density', v)}
            options={[
              { value: 'comfortable', label: 'Comfortable' },
              { value: 'compact', label: 'Compact' },
            ]}
          />
        </Field>
      </div>
    </Sheet>
  )
}

const SHORTCUTS: [string, string][] = [
  ['J / K', 'Next / previous message'],
  ['C', 'New message'],
  ['R / A / F', 'Reply / reply all / forward'],
  ['⌘Enter', 'Send (while writing)'],
  ['E', 'Archive'],
  ['#', 'Move to Trash'],
  ['S', 'Star / unstar'],
  ['U', 'Mark read / unread'],
  ['⌘K', 'Go to accounts, actions and settings'],
  ['⌘\\', 'Show / hide sidebar'],
  ['?', 'This list'],
]

export function ShortcutsSheet({ open, onClose }: { open: boolean; onClose(): void }) {
  return (
    <Sheet open={open} onClose={onClose} title="Keyboard shortcuts">
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5 px-5 py-5 text-[13px]">
        {SHORTCUTS.map(([k, v]) => (
          <div key={k} className="contents">
            <dt>
              <kbd className="rounded-md border border-border bg-surface px-2 py-0.5 font-medium">{k}</kbd>
            </dt>
            <dd className="text-text-secondary">{v}</dd>
          </div>
        ))}
      </dl>
    </Sheet>
  )
}
