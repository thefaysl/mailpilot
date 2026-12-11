import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { safeFileName, saveAttachment } from '../../src/main/attachments'

let root: string
let dir: string
const bytes = new TextEncoder().encode('data')

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mailpilot-att-'))
  dir = join(root, 'Downloads', 'Harbor Mail')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

// Names a sender could choose. Every one must end up as a plain file directly inside the attachments folder.
const HOSTILE = [
  '../../../.ssh/authorized_keys',
  '..\\..\\Windows\\System32\\evil.dll',
  '/etc/passwd',
  '~/Library/LaunchAgents/evil.plist',
  '....//....//escape.txt',
  '..',
  '.',
  '',
  '.zshrc',
  'a/b/c.txt',
  'colon:name.txt',
  'nul\u0000byte.txt',
  'line\nbreak.txt',
  'invoice‮fdp.exe', // right-to-left override: would display as "invoiceexe.pdf"
  '   ',
  `${'x'.repeat(400)}.pdf`,
]

describe('safeFileName', () => {
  it.each(HOSTILE)('%j becomes a plain file name', (name) => {
    const safe = safeFileName(name)
    // eslint-disable-next-line no-control-regex
    expect(safe).not.toMatch(/[/\\:\u0000-\u001f‮]/)
    expect(safe).not.toMatch(/^\./)
    expect(safe.length).toBeGreaterThan(0)
    expect(safe.length).toBeLessThanOrEqual(120)
  })

  it('keeps ordinary names and the extension of very long ones', () => {
    expect(safeFileName('Quarterly report (final).pdf')).toBe('Quarterly report (final).pdf')
    expect(safeFileName('Größe.pdf')).toBe('Größe.pdf')
    expect(safeFileName(`${'x'.repeat(400)}.pdf`)).toMatch(/^x{116}\.pdf$/)
    expect(safeFileName('invoice‮fdp.exe')).toBe('invoicefdp.exe') // shown as what it is
    expect(safeFileName('')).toBe('attachment')
  })
})

describe('saveAttachment', () => {
  it.each(HOSTILE)('%j is written directly inside the attachments folder and nowhere else', (name) => {
    const path = saveAttachment(dir, name, bytes)
    expect(dirname(path)).toBe(dir)
    expect(readFileSync(path, 'utf8')).toBe('data')
    expect(readdirSync(root)).toEqual(['Downloads']) // nothing escaped upwards
    expect(readdirSync(dir)).toHaveLength(1)
  })

  it('never overwrites: a second file with the same name gets a number', () => {
    const first = saveAttachment(dir, 'report.pdf', new TextEncoder().encode('one'))
    const second = saveAttachment(dir, 'report.pdf', new TextEncoder().encode('two'))
    const third = saveAttachment(dir, 'report.pdf', new TextEncoder().encode('three'))
    expect([first, second, third].map((p) => p.slice(dir.length + 1))).toEqual(['report.pdf', 'report (1).pdf', 'report (2).pdf'])
    expect(readFileSync(first, 'utf8')).toBe('one')
  })

  it('does not write through a symlink planted under the same name', () => {
    const outside = join(root, 'outside.txt')
    writeFileSync(outside, 'keep')
    saveAttachment(dir, 'placeholder', bytes) // creates the folder
    symlinkSync(outside, join(dir, 'report.pdf'))
    const path = saveAttachment(dir, 'report.pdf', new TextEncoder().encode('new'))
    expect(path).toBe(join(dir, 'report (1).pdf'))
    expect(readFileSync(outside, 'utf8')).toBe('keep')
  })
})
