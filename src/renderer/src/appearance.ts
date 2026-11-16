// Appearance settings (Appearance sheet, ⌘K). Remembered per Mac in localStorage; they are display preferences, not
// mail data. Applied to <html> as the class "dark" and data-accent / data-glass / data-density (see styles.css).
import { useEffect, useState } from 'react'

export const ACCENTS = [
  { id: 'harbor', name: 'Harbor', swatch: 'bg-[#176D70]' },
  { id: 'blue', name: 'Blue', swatch: 'bg-[#1D5FBF]' },
  { id: 'indigo', name: 'Indigo', swatch: 'bg-[#4B4FC2]' },
  { id: 'violet', name: 'Violet', swatch: 'bg-[#7340B5]' },
  { id: 'rose', name: 'Rose', swatch: 'bg-[#B0285A]' },
  { id: 'orange', name: 'Orange', swatch: 'bg-[#A14F00]' },
  { id: 'green', name: 'Green', swatch: 'bg-[#2B6E3A]' },
  { id: 'graphite', name: 'Graphite', swatch: 'bg-[#3E4C55]' },
] as const

export interface Appearance {
  theme: 'system' | 'light' | 'dark'
  accent: (typeof ACCENTS)[number]['id']
  glass: 'on' | 'off'
  density: 'comfortable' | 'compact'
}

const ALLOWED: { [K in keyof Appearance]: readonly Appearance[K][] } = {
  theme: ['system', 'light', 'dark'],
  accent: ACCENTS.map((a) => a.id),
  glass: ['on', 'off'],
  density: ['comfortable', 'compact'],
}
const DEFAULTS: Appearance = { theme: 'system', accent: 'harbor', glass: 'on', density: 'comfortable' }

function read<K extends keyof Appearance>(key: K): Appearance[K] {
  try {
    const v = localStorage.getItem(`hm.${key}`) as Appearance[K] | null
    return v !== null && ALLOWED[key].includes(v) ? v : DEFAULTS[key]
  } catch {
    return DEFAULTS[key]
  }
}

export function loadAppearance(): Appearance {
  return { theme: read('theme'), accent: read('accent'), glass: read('glass'), density: read('density') }
}

const darkScheme = () => window.matchMedia('(prefers-color-scheme: dark)')

export function applyAppearance(a: Appearance): void {
  const root = document.documentElement
  root.classList.toggle('dark', a.theme === 'dark' || (a.theme === 'system' && darkScheme().matches))
  root.dataset.accent = a.accent
  root.dataset.glass = a.glass
  root.dataset.density = a.density
}

export function useAppearance() {
  const [a, setA] = useState(loadAppearance)
  useEffect(() => {
    applyAppearance(a)
    // "System" follows macOS live.
    const mq = darkScheme()
    const onChange = () => applyAppearance(a)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [a])
  function set<K extends keyof Appearance>(key: K, value: Appearance[K]) {
    setA((prev) => ({ ...prev, [key]: value }))
    try {
      localStorage.setItem(`hm.${key}`, value)
    } catch {
      // storage unavailable: the choice lasts until the app quits
    }
  }
  return { ...a, set }
}
