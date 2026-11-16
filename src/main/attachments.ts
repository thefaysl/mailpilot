// Saving an attachment to disk (P4b), only when asked. The file name comes from the sender, so it is hostile input:
// it must never choose the folder, overwrite a file, or hide what it is. Nothing here opens or runs the file.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'

const MAX_NAME = 120

/** A plain file name: no folders, no control characters, no leading dot, never empty. */
export function safeFileName(name: string): string {
  const base = name
    .normalize('NFC')
    // Path separators (also the ones macOS shows as "/" or ":") and anything that could climb or hide.
    .split(/[/\\:]/)
    .pop()!
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '') // control and text-direction characters
    .replace(/[<>"|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+/, '') // no hidden files, no "." or ".."
    .replace(/[.\s]+$/, '')
  if (!base) return 'attachment'
  if (base.length <= MAX_NAME) return base
  const dot = base.lastIndexOf('.')
  const ext = dot > 0 && base.length - dot <= 16 ? base.slice(dot) : ''
  return base.slice(0, MAX_NAME - ext.length) + ext
}

/**
 * Writes the bytes into `dir` under a safe, unused name ("file.pdf", "file (1).pdf", …) and returns the full path.
 * Never overwrites: the file is created exclusively.
 */
export function saveAttachment(dir: string, name: string, data: Uint8Array): string {
  const root = resolve(dir)
  mkdirSync(root, { recursive: true })
  const safe = safeFileName(name)
  const dot = safe.lastIndexOf('.')
  const [stem, ext] = dot > 0 ? [safe.slice(0, dot), safe.slice(dot)] : [safe, '']
  for (let n = 0; n < 1000; n++) {
    const path = resolve(root, n === 0 ? safe : `${stem} (${n})${ext}`)
    // Belt and braces: whatever safeFileName returned, the result must sit directly inside the folder.
    if (!path.startsWith(root + sep) || path.slice(root.length + 1).includes(sep)) throw new Error('unsafe attachment path')
    try {
      writeFileSync(path, data, { flag: 'wx', mode: 0o600 })
      return path
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  }
  throw new Error('too many files with this name')
}

export const attachmentsDir = (downloads: string) => join(downloads, 'Harbor Mail')
