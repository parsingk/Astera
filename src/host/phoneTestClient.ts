// A phone, for the tests (Mobile M1 design §13): what the app will do, with nothing of the Host in it but the shared texts.
// It holds a P-256 key, connects by TLS 1.3 to the one computer whose key the QR code named, and speaks the phone frames.
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { createReassembler } from '../core/remote/chunks'
import { digitsOfHash, parsePhoneOffer, PHONE_PROTOCOL, phoneAuthText, phoneCodeText, phonePairText, type ProtocolRange } from '../core/remote/phoneText'
import { connectPinned } from '../core/remote/pin'
import { createLineReader } from './framing'

type Frame = Record<string, unknown> & { t: string }

export interface PhoneConn {
  send(m: unknown): void
  /** The next frame of this kind that was not taken yet, or null when the connection ended first. */
  next(...kinds: string[]): Promise<Frame | null>
  /** Every frame that came, in order. */
  frames: Frame[]
  closed: Promise<void>
  close(): void
}

/** Connects as a phone does, to the pinned key or not at all. */
export async function dial(o: { host?: string; port: number; pin: string; answerPings?: boolean }): Promise<PhoneConn> {
  const sock = await connectPinned({ host: o.host ?? '127.0.0.1', port: o.port, pin: o.pin })
  const frames: Frame[] = []
  const untaken: Frame[] = []
  const waiting: Array<{ kinds: string[]; give(f: Frame | null): void }> = []
  let ended = false
  const pieces = createReassembler()
  const take = (f: Frame): void => {
    if (f.t === 'chunk') {
      const text = pieces.add(f as never)
      if (typeof text === 'string') take(JSON.parse(text) as Frame)
      return
    }
    if (f.t === 'ping' && o.answerPings !== false) sock.write('{"t":"pong"}\n')
    frames.push(f)
    const i = waiting.findIndex((w) => w.kinds.includes(f.t))
    if (i >= 0) waiting.splice(i, 1)[0].give(f)
    else untaken.push(f)
  }
  const closed = new Promise<void>((done) =>
    sock.once('close', () => {
      ended = true
      for (const w of waiting.splice(0)) w.give(null)
      done()
    })
  )
  sock.setEncoding('utf8')
  sock.on('data', createLineReader({ maxLine: 2 << 20, onMessage: (v) => take(v as Frame), onBadLine: () => {}, onHandlerError: () => {}, onOverflow: () => sock.destroy() }))
  return {
    send: (m) => void sock.write(`${JSON.stringify(m)}\n`),
    next: (...kinds) => {
      const i = untaken.findIndex((f) => kinds.includes(f.t))
      if (i >= 0) return Promise.resolve(untaken.splice(i, 1)[0])
      return ended ? Promise.resolve(null) : new Promise((give) => waiting.push({ kinds, give }))
    },
    frames,
    closed,
    close: () => sock.destroy()
  }
}

export type TestPhone = ReturnType<typeof makePhone>

export function makePhone(name = 'Pixel') {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const key = publicKey.export({ type: 'spki', format: 'der' }).toString('base64url')
  const signed = (text: string): string => sign('sha256', Buffer.from(text, 'utf8'), privateKey).toString('base64url')
  const phone = {
    key,
    name,
    signed,
    /** Its id once paired, and the computer it is paired with. */
    device: null as string | null,
    computer: null as { port: number; pin: string } | null,
    /** Reads the QR code's text and asks: answers the digits on its own screen, and how it ends. */
    ask: async (text: string, over: Record<string, unknown> = {}): Promise<{ conn: PhoneConn; digits: string; done: Promise<Frame | null> }> => {
      const o = parsePhoneOffer(text)
      if ('error' in o) throw new Error(o.error)
      const conn = await dial({ port: o.port, pin: o.fingerprint })
      const parts = { fingerprint: o.fingerprint, offer: o.offer, key }
      conn.send({ t: 'phone-pair', offer: o.offer, key, name, platform: 'android', signature: signed(phonePairText(parts)), protocol: PHONE_PROTOCOL, ...over })
      const done = conn.next('phone-paired', 'phone-refused', 'error').then((f) => {
        if (f?.t === 'phone-paired') {
          phone.device = f.device as string
          phone.computer = { port: o.port, pin: o.fingerprint }
        }
        return f
      })
      return { conn, digits: digitsOfHash(createHash('sha256').update(phoneCodeText(parts), 'utf8').digest()), done }
    },
    /** Signs in: the connection, and the frame that ended the sign-in (`phone-ready`, or why not). */
    signIn: async (over: { device?: string; protocol?: ProtocolRange; port?: number; proof?: (nonce: string) => string } = {}): Promise<{ conn: PhoneConn; answer: Frame | null }> => {
      if (!phone.computer) throw new Error('this phone is paired with nothing')
      const pin = phone.computer.pin
      const device = over.device ?? phone.device!
      const conn = await dial({ port: over.port ?? phone.computer.port, pin })
      conn.send({ t: 'phone-hello', device, protocol: over.protocol ?? PHONE_PROTOCOL })
      const c = await conn.next('phone-challenge', 'phone-refused', 'error')
      if (c?.t !== 'phone-challenge') return { conn, answer: c }
      const nonce = c.nonce as string
      conn.send({ t: 'phone-proof', signature: over.proof ? over.proof(nonce) : signed(phoneAuthText({ fingerprint: pin, device, nonce })), client: { version: '1.0.0' } })
      return { conn, answer: await conn.next('phone-ready', 'phone-refused', 'error') }
    }
  }
  return phone
}

let calls = 0
/** One call on a signed-in connection; null when the connection ended with no answer. */
export async function callOn(conn: PhoneConn, cmd: string, args: Record<string, unknown> = {}, over: { request?: string; retry?: true } = {}): Promise<{ status: number; body: Record<string, unknown>; replayed?: true } | null> {
  const id = `k${++calls}`
  conn.send({ t: 'call', id, cmd, args, ...over })
  for (;;) {
    const f = await conn.next('result')
    if (!f) return null
    if (f.id === id) return { status: f.status as number, body: f.body as Record<string, unknown>, ...(f.replayed ? { replayed: true as const } : {}) }
  }
}
