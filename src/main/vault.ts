// Encrypted credential files. Encryption is injected: Electron safeStorage in the app
// (key held in the macOS Keychain), a fake in tests. Refuses to store anything in plaintext.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface Encryptor {
  isAvailable(): boolean
  encrypt(plain: string): Buffer
  decrypt(cipher: Buffer): string
}

export class VaultUnavailableError extends Error {
  constructor() {
    super('Secure storage is unavailable')
  }
}

const KEY = /^[0-9a-f-]{36}$/

export class Vault {
  constructor(
    private readonly dir: string,
    private readonly enc: Encryptor,
  ) {}

  get available(): boolean {
    return this.enc.isAvailable()
  }

  private file(key: string): string {
    if (!KEY.test(key)) throw new Error('Invalid vault key')
    return join(this.dir, `${key}.bin`)
  }

  put(key: string, value: string): void {
    if (!this.available) throw new VaultUnavailableError()
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    writeFileSync(this.file(key), this.enc.encrypt(value), { mode: 0o600 })
  }

  get(key: string): string | null {
    if (!this.available) throw new VaultUnavailableError()
    try {
      return this.enc.decrypt(readFileSync(this.file(key)))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    }
  }

  delete(key: string): void {
    rmSync(this.file(key), { force: true })
  }
}
