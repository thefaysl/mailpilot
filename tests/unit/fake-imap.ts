// In-process fake IMAP server over real TLS (test-only certificate in tests/fixtures/imap). Speaks the subset of
// IMAP4rev1 that imapflow uses; unknown commands answer BAD so gaps show up as test failures, not silent passes.
import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { createServer, type Server, type TLSSocket } from 'node:tls'

const DIR = join(__dirname, '../fixtures/imap')
export const TEST_CA = readFileSync(join(DIR, 'test-server.crt'))

/** Splits IMAP arguments: atoms, "quoted strings" and already-inlined literals. */
export function parseArgs(s: string): string[] {
  const out: string[] = []
  let i = 0
  while (i < s.length) {
    if (s[i] === ' ') i++
    else if (s[i] === '"') {
      let v = ''
      for (i++; i < s.length && s[i] !== '"'; i++) v += s[i] === '\\' ? s[++i] : s[i]
      out.push(v)
      i++
    } else {
      const end = s.indexOf(' ', i)
      out.push(s.slice(i, end === -1 ? s.length : end))
      i = end === -1 ? s.length : end
    }
  }
  return out
}

export class FakeImap {
  users = new Map<string, string>([['owner', 'app-pass-1234']])
  capabilities = ['IMAP4rev1', 'IDLE', 'UIDPLUS', 'SPECIAL-USE']
  /** Commands received, with LOGIN arguments removed. */
  commands: string[] = []
  private server: Server | null = null
  private sockets = new Set<TLSSocket>()

  async listen(): Promise<number> {
    this.server = createServer({ key: readFileSync(join(DIR, 'test-server.key')), cert: TEST_CA }, (s) => this.session(s))
    await new Promise<void>((r) => this.server!.listen(0, '127.0.0.1', r))
    return (this.server.address() as AddressInfo).port
  }

  async close(): Promise<void> {
    for (const s of this.sockets) s.destroy()
    await new Promise((r) => this.server?.close(r))
  }

  private session(sock: TLSSocket) {
    this.sockets.add(sock)
    sock.on('close', () => this.sockets.delete(sock))
    sock.on('error', () => undefined)
    const send = (line: string) => sock.write(line + '\r\n')
    send(`* OK [CAPABILITY ${this.capabilities.join(' ')}] fake ready`)

    let buf = Buffer.alloc(0)
    let pending = '' // command text gathered so far (literals inlined as quoted strings)
    let literal = -1
    sock.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk])
      for (;;) {
        if (literal >= 0) {
          if (buf.length < literal) return
          pending += `"${buf.subarray(0, literal).toString('utf8').replace(/[\\"]/g, '\\$&')}"`
          buf = buf.subarray(literal)
          literal = -1
          continue
        }
        const nl = buf.indexOf('\r\n')
        if (nl === -1) return
        const line = buf.subarray(0, nl).toString('utf8')
        buf = buf.subarray(nl + 2)
        const lit = line.match(/\{(\d+)(\+?)\}$/)
        if (lit) {
          pending += line.slice(0, lit.index)
          literal = Number(lit[1])
          if (!lit[2]) send('+ go ahead')
          continue
        }
        const full = pending + line
        pending = ''
        this.handle(full, send, sock)
      }
    })
  }

  private handle(line: string, send: (l: string) => void, sock: TLSSocket) {
    const sp = line.indexOf(' ')
    const tag = line.slice(0, sp)
    const rest = line.slice(sp + 1)
    const cmd = rest.split(' ', 1)[0]!.toUpperCase()
    const args = parseArgs(rest.slice(cmd.length + 1))
    this.commands.push(cmd === 'LOGIN' ? 'LOGIN' : rest)
    switch (cmd) {
      case 'CAPABILITY':
        send(`* CAPABILITY ${this.capabilities.join(' ')}`)
        return send(`${tag} OK done`)
      case 'NOOP':
        return send(`${tag} OK done`)
      case 'LOGIN':
        if (this.users.get(args[0]!) === args[1]) return send(`${tag} OK [CAPABILITY ${this.capabilities.join(' ')}] logged in`)
        return send(`${tag} NO [AUTHENTICATIONFAILED] Authentication failed.`)
      case 'LOGOUT':
        send('* BYE bye')
        send(`${tag} OK done`)
        return void sock.end()
      default:
        return send(`${tag} BAD unknown command`)
    }
  }
}
