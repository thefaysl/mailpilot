import { cn } from './cn'

/** An account's colour dot (pass its bg-account-N class). */
export function Dot({ className }: { className: string }) {
  return <span aria-hidden="true" className={cn('inline-block size-2 shrink-0 rounded-full', className)} />
}

/** "Ada Lovelace" → "AL", for avatar circles. */
export function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean)
  return words.slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?'
}
