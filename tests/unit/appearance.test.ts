import { afterEach, expect, test, vi } from 'vitest'
import { loadAppearance } from '../../src/renderer/src/appearance'

afterEach(() => vi.unstubAllGlobals())

const storage = (items: Record<string, string>) => ({ getItem: (k: string) => items[k] ?? null })

test('saved appearance is read back', () => {
  vi.stubGlobal('localStorage', storage({ 'hm.theme': 'dark', 'hm.accent': 'violet', 'hm.glass': 'off', 'hm.density': 'compact' }))
  expect(loadAppearance()).toEqual({ theme: 'dark', accent: 'violet', glass: 'off', density: 'compact' })
})

test('unknown saved values fall back to the defaults', () => {
  vi.stubGlobal('localStorage', storage({ 'hm.theme': 'neon', 'hm.accent': 'red; background:url(x)', 'hm.glass': '1' }))
  expect(loadAppearance()).toEqual({ theme: 'system', accent: 'harbor', glass: 'on', density: 'comfortable' })
})

test('unavailable storage gives the defaults instead of throwing', () => {
  vi.stubGlobal('localStorage', {
    getItem: () => {
      throw new Error('denied')
    },
  })
  expect(loadAppearance()).toEqual({ theme: 'system', accent: 'harbor', glass: 'on', density: 'comfortable' })
})
