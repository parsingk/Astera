// The Remote Gateway (remote runtime design §2.3, §3.1, §3.2, §4.4): the process that faces the network. It owns
// TLS, untrusted parsing, per-connection budgets and heartbeat, and speaks to the Host over its own stdin and stdout
// (the link). It decides nothing about who a controller is: it hashes the token it was shown and the Host answers.
// Nothing here writes a frame, a token or a code to a log.
import net from 'node:net'
import tls, { type TLSSocket } from 'node:tls'
import path from 'node:path'
import { loadIdentity } from '../../core/remote/identity'
import { openSecretStore, SecretFileUnsafe } from '../../core/secrets/secretStore'
import type { Readable, Writable } from 'node:stream'
import { createLineReader } from '../../host/framing'
import { sha256Base64url } from '../../host/controllers'
import { refusedAnswer } from '../../host/gatewayLink'
import { createLaneWriter, type LaneWriter } from '../../core/remote/lanes'
import { CHUNK_THRESHOLD, chunksOf, createReassembler } from '../../core/remote/chunks'
import { FRAME_CAP, parseControllerFrame, parseLinkFrame, type HostLinkFrame } from '../../core/remote/frames'

export interface GatewayLimits {
  /** Connections signed in at once. */
  connections: number
  /** Connections not signed in yet, in all and from one address (security audit SEC-2): kept apart from the signed-in
   *  budget, so sockets that say nothing cannot hold paired controllers off. */
  unauthed: number
  unauthedPerAddress: number
  /** Open sockets from one address, before the TLS handshake ends as after. */
  perAddress: number
  inFlight: number
  firstFrameMs: number
  /** How long the Host has to answer an `auth` or a `redeem` (second pass RR-6). */
  answerMs: number
  /** How long a phone may wait for the person to confirm it (Mobile M1 design §6): past the two minutes the Host gives, so
   *  the Host's own answer comes first. */
  phoneWaitMs: number
  /** How long a phone has to sign its challenge, as long as the Host takes it. */
  phoneProofMs: number
  pingMs: number
  silenceMs: number
  /** The same two for a phone at rest (Mobile M4 design §4): each ping wakes it. */
  restPingMs: number
  restSilenceMs: number
  queuePerConn: number
  queueTotal: number
  /** Results waiting for one connection, and for all of them, in their pieces (security audit SEC-1). */
  replyPerConn: number
  replyTotal: number
  redeemPerMinute: number
  /** Between two tries of an address it could not listen at, while it listens at another. */
  rebindMs: number
}

export const GATEWAY_LIMITS: GatewayLimits = {
  connections: 16,
  unauthed: 8,
  unauthedPerAddress: 2,
  // A machine's app, its MCP servers and its commands share one address (final review I-3).
  perAddress: 32,
  inFlight: 32,
  firstFrameMs: 10_000,
  answerMs: 30_000,
  phoneWaitMs: 130_000,
  phoneProofMs: 30_000,
  pingMs: 15_000,
  silenceMs: 45_000,
  restPingMs: 240_000,
  restSilenceMs: 600_000,
  queuePerConn: 8 << 20,
  queueTotal: 64 << 20,
  // The largest reply (64 MiB) as base64 pieces, with room; all connections together, two of those.
  replyPerConn: 96 << 20,
  replyTotal: 128 << 20,
  redeemPerMinute: 10,
  rebindMs: 30_000
}

/** A peer on this computer: 127.0.0.0/8, ::1, or either as an IPv4-mapped IPv6 address. Every controller that
 *  comes over SSH reaches the Gateway from here (`ssh -W` on the server), so the per-address limits would let two
 *  handshakes in at a time across every computer paired that way (managed SSH design §4b). */
export function isLoopbackPeer(address: string): boolean {
  const a = address.toLowerCase()
  if (a === '::1') return true
  const v4 = a.startsWith('::ffff:') ? a.slice(7) : a
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4)
}

export interface GatewayHandle {
  address: string
  port: number
  close(): Promise<void>
  /** What the Gateway is holding, for tests: how many addresses it keeps redeem attempts for. */
  stats(): { redeemAddresses: number }
}

export interface GatewayIdentity {
  keyPem: string
  certPem: string
  spkiSha256: string
}

interface Conn {
  id: string
  sock: TLSSocket
  /** The last three before `ready` are a phone's: it asked to pair or said who it is, waits for the person, was given its
   *  challenge, and signed it. */
  state: 'new' | 'authing' | 'redeeming' | 'asking' | 'waiting' | 'proving' | 'checking' | 'ready' | 'closing'
  /** A phone, once it is signed in, and whether it is at rest. */
  phone: boolean
  rest: boolean
  beat?: ReturnType<typeof setInterval>
  inFlight: Set<string>
  /** In-flight calls that carried a request id (final review I-2). */
  requested: Set<string>
  heard: number
  /** The socket's bytesWritten at the last beat, and when it last moved or had nothing waiting (final review I-1). */
  wrote: number
  movedAt: number
  out: LaneWriter
  timers: Array<ReturnType<typeof setTimeout>>
  /** Whether the Host has been told about this connection, so it must be told when it closes. */
  announced: boolean
  /** Subscriptions this Gateway ended for falling behind (§3.7): their output is dropped until the controller
   *  subscribes again under the same id. */
  ended: Set<string>
  /** Subscriptions asked for and not yet answered by the Host: output under their id is from an earlier stream until
   *  the Host's `subscribed` or `sub-error` marks where the new one starts (Phase 8 review I5). */
  awaiting: Set<string>
}

export const bindCode = (e: NodeJS.ErrnoException): string => {
  if (e.code === 'EADDRINUSE') return 'BIND_IN_USE'
  if (e.code === 'EACCES' || e.code === 'EPERM') return 'BIND_DENIED'
  return 'BIND_ADDRESS'
}

const REMOTE_OFF = 'Remote is off on this Runtime'
interface BindFailure {
  code: string
  message: string
}
/** The addresses that already take what comes to 127.0.0.1, and the one that is this computer's alone. Any other is served
 *  at 127.0.0.1 too: a computer paired over SSH connects there (`ssh -W`), and an address chosen for a phone, or for the
 *  computers of one's own network, must not cut it off. */
const HAS_LOOPBACK: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '::1', '0.0.0.0', '::'])

export async function startGateway(o: {
  identity: GatewayIdentity
  listen: string
  /** The phones' own addresses (core/remote/addresses.ts `gatewayAddresses`): a phone connects there, a computer does not. */
  phones?: string[]
  port: number
  link: { input: Readable; output: Writable }
  limits?: Partial<GatewayLimits>
  now?(): number
  /** Whether a peer is on this computer, so held to the overall limits only. `isLoopbackPeer` unless a test stands
   *  a loopback socket in for one on another computer. */
  localPeer?(address: string): boolean
  /** The link can no longer be read (an over-cap line). The command exits non-zero; the supervisor restarts it. */
  onLinkBroken?(): void
  /** What went less than well without ending the Gateway: a line for its diagnostics. */
  log?(message: string): void
}): Promise<GatewayHandle | { error: { code: string; message: string } }> {
  const lim = { ...GATEWAY_LIMITS, ...o.limits }
  const now = o.now ?? Date.now
  const localPeer = o.localPeer ?? isLoopbackPeer
  const phonesAt = o.phones ?? []
  const conns = new Map<string, Conn>()
  const redeems = new Map<string, number[]>()
  let seq = 0

  const toHost = (m: unknown): void => {
    o.link.output.write(`${JSON.stringify(m)}\n`)
  }

  const sendTo = (c: Conn, m: unknown): void => {
    if (c.sock.destroyed) return
    const line = JSON.stringify(m)
    const lines = Buffer.byteLength(line) > CHUNK_THRESHOLD ? chunksOf(`r${++seq}`, line).map((f) => `${JSON.stringify(f)}\n`) : [`${line}\n`]
    const result = (m as { t?: string; id?: string }).t === 'result' ? (m as { id: string }) : null
    if (!result) {
      for (const l of lines) c.out.control(l)
      return checkTotal()
    }
    // Results on their own lane and budget (security audit SEC-1): on control a reply of a few MiB passed the hard cap
    // and the controller was cut off. Past the budget it is refused, and the connection stays.
    const bytes = lines.reduce((n, l) => n + Buffer.byteLength(l), 0)
    const asked = c.requested.delete(result.id)
    let waiting = 0
    let largest: Conn | null = null
    const held = (x: Conn): number => x.out.queued() + x.out.replyQueued()
    for (const x of conns.values()) {
      waiting += x.out.replyQueued()
      if (x !== c && x.state !== 'closing' && x.out.replyQueued() > 0 && (!largest || held(x) > held(largest))) largest = x
    }
    // Past the budget the connection holding the most goes, as with the queue total (final review I-1): one controller
    // that asks and never reads must not have every other one's answers refused. Its bytes go when its socket does.
    if (waiting + bytes > lim.replyTotal && largest) closeConn(largest, 'RUNTIME_BUSY')
    else if (waiting + bytes > lim.replyTotal) return refuseResult(c, result.id, asked)
    if (!c.out.reply(lines)) return refuseResult(c, result.id, asked)
    checkTotal()
  }

  const refuseResult = (c: Conn, id: string, asked: boolean): void => {
    const a = refusedAnswer(asked)
    c.out.control(`${JSON.stringify({ t: 'error', code: a.code, message: a.error, id })}\n`)
    checkTotal()
  }

  /** A subscription's frame on the connection's stream lane (§3.7): output, and a checkpoint admitted whole (Phase 8
   *  review I3), in chunks when it is large. Nothing goes to a connection that is closing. */
  const streamTo = (c: Conn, sub: string, m: unknown, last: number, admit: boolean): void => {
    if (c.sock.destroyed || c.state === 'closing') return
    const line = JSON.stringify(m)
    const parts = Buffer.byteLength(line) > CHUNK_THRESHOLD ? chunksOf(`r${++seq}`, line).map((f) => JSON.stringify(f)) : [line]
    for (const part of parts) c.out.stream(sub, `${part}\n`, last, { admit })
    checkTotal()
  }

  /** The whole Gateway's budget, control and streams alike: past it, the connection holding the most goes. */
  const checkTotal = (): void => {
    let total = 0
    let largest: Conn | null = null
    for (const x of conns.values()) {
      const q = x.out.queued()
      total += q
      if (!largest || q > largest.out.queued()) largest = x
    }
    if (total > lim.queueTotal && largest) closeConn(largest, 'RUNTIME_BUSY')
  }

  const closeConn = (c: Conn, code: string): void => {
    if (c.state === 'closing') return
    c.state = 'closing'
    sendTo(c, { t: 'closing', code })
    c.sock.end()
    // A peer that never reads would keep the socket open on `end`; it goes for good shortly after.
    c.timers.push(setTimeout(() => c.sock.destroy(), 2000).unref())
  }

  const refuse = (c: Conn, code: string, message: string): void => {
    sendTo(c, { t: 'error', code, message })
    closeConn(c, code)
  }

  /** Moves `c` on, and closes it if it is still there after `ms`. */
  const enter = (c: Conn, state: Conn['state'], ms: number, message: string): void => {
    c.state = state
    c.timers.push(
      setTimeout(() => {
        if (c.state === state) refuse(c, 'REMOTE_TIMEOUT', message)
      }, ms).unref()
    )
  }
  /** The Host is asked: it has answerMs. */
  const awaitHost = (c: Conn, state: 'authing' | 'redeeming' | 'asking' | 'checking'): void => enter(c, state, lim.answerMs, 'the Runtime did not answer the sign-in in time')
  /** Whether this address has tried to pair too often in the last minute, a computer or a phone; counts this try. */
  const pairsTooOften = (c: Conn): boolean => {
    const from = c.sock.remoteAddress ?? '?'
    const recent = (redeems.get(from) ?? []).filter((t) => now() - t < 60_000)
    if (recent.length >= lim.redeemPerMinute) {
      refuse(c, 'RUNTIME_BUSY', 'too many pairing attempts from this address; wait a minute')
      return true
    }
    redeems.set(from, [...recent, now()])
    return false
  }
  /** The signed-in budget counts signed-in connections only (security audit SEC-2). */
  const full = (c: Conn): boolean => {
    if ([...conns.values()].filter((x) => x.state === 'ready').length < lim.connections) return false
    refuse(c, 'RUNTIME_BUSY', `at most ${lim.connections} controllers at once`)
    return true
  }
  /** Asks whether the controller is still there, again and again, as often as it is to be asked now. */
  const keepBeat = (c: Conn): void => {
    clearInterval(c.beat)
    const silence = c.rest ? lim.restSilenceMs : lim.silenceMs
    c.movedAt = now()
    c.beat = setInterval(() => {
      if (now() - c.heard > silence) return refuse(c, 'REMOTE_TIMEOUT', 'the controller stopped answering')
      // A controller that pings but reads nothing (final review I-1): its output has not moved for silenceMs with
      // something waiting, and it goes, as one that stops answering does.
      const wrote = c.sock.bytesWritten
      if (wrote !== c.wrote || c.out.queued() + c.out.replyQueued() === 0) {
        c.wrote = wrote
        c.movedAt = now()
      } else if (now() - c.movedAt > silence) return void c.sock.destroy()
      // One that waits for the person says nothing by itself, and is asked too: a phone that went away is found
      if (c.state === 'ready' || c.state === 'waiting') sendTo(c, { t: 'ping' })
    }, c.rest ? lim.restPingMs : lim.pingMs)
    c.beat.unref()
  }
  const onControllerFrame = (c: Conn, v: unknown): void => {
    c.heard = now()
    const f = parseControllerFrame(v)
    if ('error' in f) return refuse(c, 'REMOTE_BAD_FRAME', f.error)
    if (f.t === 'ping') return sendTo(c, { t: 'pong' })
    if (f.t === 'pong') return
    // It would be a door for computers that the person opened for phones only. Off, not unpaired, to whoever tries it
    if (c.state === 'new' && (f.t === 'auth' || f.t === 'redeem') && c.sock.localAddress !== undefined && phonesAt.includes(c.sock.localAddress))
      return refuse(c, 'RUNTIME_OFFLINE', 'only phones connect at this address')
    if (c.state === 'new' && f.t === 'auth') {
      c.announced = true
      awaitHost(c, 'authing')
      // Who the controller says it is goes with the hash (remote governance design §7.2); the token itself never does.
      return toHost({ t: 'auth', conn: c.id, tokenHash: sha256Base64url(f.token), client: f.client })
    }
    if (c.state === 'new' && f.t === 'redeem') {
      if (pairsTooOften(c)) return
      // Announced too (second pass RR-4): its close must reach the Host, which takes back a pairing nobody received.
      c.announced = true
      awaitHost(c, 'redeeming')
      return toHost({ t: 'redeem', conn: c.id, code: f.code, name: f.name })
    }
    if (c.state === 'new' && (f.t === 'phone-pair' || f.t === 'phone-hello')) {
      if (f.t === 'phone-pair' && pairsTooOften(c)) return
      c.announced = true
      awaitHost(c, 'asking')
      return toHost({ ...f, conn: c.id })
    }
    if (c.state === 'proving' && f.t === 'phone-proof') {
      awaitHost(c, 'checking')
      return toHost({ ...f, conn: c.id })
    }
    if (f.t === 'phone-rest' && c.phone && c.state === 'ready') {
      c.rest = f.on
      return keepBeat(c)
    }
    if (f.t === 'subscribe' || f.t === 'unsubscribe') {
      if (c.state !== 'ready') return refuse(c, 'RUNTIME_AUTH_FAILED', 'authenticate before subscribing')
      // A new subscription under an id this Gateway ended is a resubscribe: its output flows again once the Host has
      // answered it (anything before that answer belongs to the stream it replaces).
      c.ended.delete(f.sub)
      c.out.dropStream(f.sub)
      if (f.t === 'subscribe') c.awaiting.add(f.sub)
      else c.awaiting.delete(f.sub)
      return toHost({ ...f, conn: c.id })
    }
    if (f.t === 'call') {
      if (c.state !== 'ready') return refuse(c, 'RUNTIME_AUTH_FAILED', 'authenticate before calling')
      if (c.inFlight.has(f.id)) return sendTo(c, { t: 'error', code: 'REMOTE_BAD_FRAME', message: 'that call id is already in flight', id: f.id })
      if (c.inFlight.size >= lim.inFlight)
        return sendTo(c, { t: 'error', code: 'RUNTIME_BUSY', message: `at most ${lim.inFlight} calls in flight per connection`, id: f.id })
      c.inFlight.add(f.id)
      if (f.request) c.requested.add(f.id)
      return toHost({ t: 'call', conn: c.id, id: f.id, cmd: f.cmd, args: f.args, ...(f.request ? { request: f.request } : {}), ...(f.retry ? { retry: true } : {}) })
    }
    return refuse(c, 'REMOTE_BAD_FRAME', `${f.t} is not expected now`)
  }

  const onHostFrame = (f: HostLinkFrame): void => {
    const c = conns.get(f.conn)
    if (!c) return
    switch (f.t) {
      case 'authed':
        if (c.state !== 'authing') return
        if (f.code === 'RUNTIME_BUSY') return refuse(c, 'RUNTIME_BUSY', 'this pairing already has as many connections open as it may')
        if (f.code === 'RUNTIME_OFFLINE') return refuse(c, 'RUNTIME_OFFLINE', REMOTE_OFF)
        if (!f.ok || !f.hello) return refuse(c, 'RUNTIME_AUTH_FAILED', 'this token is not paired with this Runtime')
        if (full(c)) return
        c.state = 'ready'
        return sendTo(c, f.hello)
      case 'redeemed':
        if (c.state !== 'redeeming') return
        if (!f.ok && f.reason === 'off') return refuse(c, 'RUNTIME_OFFLINE', REMOTE_OFF)
        if (!f.ok || !f.clientId || !f.token) return refuse(c, 'RUNTIME_AUTH_FAILED', `pairing refused (${f.reason ?? 'unknown'})`)
        // The token goes to this controller once and is not kept here; it reconnects with `auth`.
        sendTo(c, { t: 'paired', clientId: f.clientId, token: f.token })
        return closeConn(c, 'PAIRED')
      case 'result':
        if (!c.inFlight.delete(f.id)) return
        return sendTo(c, { t: 'result', id: f.id, status: f.status, body: f.body, ...(f.replayed ? { replayed: true } : {}), ...(f.observed ? { observed: true } : {}) })
      case 'close-conn':
        return closeConn(c, f.code)
      case 'phone':
        if (f.then === 'close' && (c.state === 'asking' || c.state === 'waiting' || c.state === 'checking')) {
          sendTo(c, f.frame)
          return closeConn(c, f.frame.t === 'phone-refused' ? f.frame.code : 'PAIRED')
        }
        if (f.then === 'wait' && c.state === 'asking') enter(c, 'waiting', lim.phoneWaitMs, 'nobody confirmed this phone in time')
        else if (f.then === 'prove' && c.state === 'asking') enter(c, 'proving', lim.phoneProofMs, 'the phone did not sign its challenge in time')
        else if (f.then === 'ready' && c.state === 'checking') {
          if (full(c)) return
          c.state = 'ready'
          c.phone = true
        } else return
        return sendTo(c, f.frame)
      case 'chunk':
        return
      // A subscription's frames (§3.7) go to that connection alone, without the connection id. Output goes on the
      // connection's stream lane, so one controller that stops reading fills only its own queue.
      case 'pty-out': {
        if (c.ended.has(f.sub) || c.awaiting.has(f.sub)) return
        const { conn: _conn, ...frame } = f
        return streamTo(c, f.sub, frame, f.events[f.events.length - 1]?.seq ?? 0, false)
      }
      case 'checkpoint': {
        if (c.ended.has(f.sub) || c.awaiting.has(f.sub)) return
        const { conn: _conn, ...frame } = f
        return streamTo(c, f.sub, frame, f.checkpoint.watermark, true)
      }
      case 'subscribed':
      case 'output-gap':
      case 'sub-error': {
        if (f.t === 'subscribed' || f.t === 'sub-error' || f.t === 'output-gap') c.awaiting.delete(f.sub)
        if (f.t === 'output-gap' || f.t === 'sub-error') c.out.dropStream(f.sub)
        const { conn: _conn, ...frame } = f
        return sendTo(c, frame)
      }
    }
  }

  /** The Host's large results arrive in pieces (§3.1); put back together, each is handled like any other frame. */
  // Unfinished checkpoints of many subscriptions now arrive between a reply's pieces (final review M-2): more may be open
  // than the default 16, held to a total instead.
  const fromHost = createReassembler({ maxOpen: 256, totalCap: 192 << 20 })
  const onHostLine = (v: unknown): void => {
    const f = parseLinkFrame(v, 'host')
    if ('error' in f) return
    if (f.t !== 'chunk') return onHostFrame(f)
    const whole = fromHost.add(f)
    if (typeof whole !== 'string') return
    try {
      onHostLine(JSON.parse(whole))
    } catch {
      /* a broken reassembly is dropped; its call stays unanswered until the controller gives up on it */
    }
  }

  o.link.input.setEncoding('utf8')
  o.link.input.on(
    'data',
    createLineReader({
      maxLine: FRAME_CAP + 1024,
      onMessage: onHostLine,
      onBadLine: () => {},
      onHandlerError: () => {},
      // The reader stops for good after an overflow, so a Gateway that cannot hear its Host must not stay up: it
      // exits and the supervisor starts a fresh one.
      onOverflow: () => o.onLinkBroken?.()
    })
  )

  // A peer that never finishes the handshake holds no connection slot (those are taken after it), so it is bounded
  // here instead: the same time as a first frame, and a ceiling on open sockets of any kind. `handshakeTimeout` alone
  // does not do it: measured, it never fires for a peer that sends nothing at all.
  const handshaking = new Map<string, { raw: net.Socket; timer: ReturnType<typeof setTimeout> }>()
  const peerKey = (s: { remoteAddress?: string; remotePort?: number }): string => `${s.remoteAddress ?? '?'}|${s.remotePort ?? 0}`
  const server = tls.createServer({ key: o.identity.keyPem, cert: o.identity.certPem, minVersion: 'TLSv1.3', handshakeTimeout: lim.firstFrameMs }, (sock) => {
    const pending = handshaking.get(peerKey(sock))
    if (pending) clearTimeout(pending.timer)
    handshaking.delete(peerKey(sock))
    sock.setEncoding('utf8')
    sock.on('error', () => {})
    const c: Conn = {
      id: `c${++seq}`,
      sock,
      state: 'new',
      phone: false,
      rest: false,
      inFlight: new Set(),
      requested: new Set(),
      heard: now(),
      wrote: 0,
      movedAt: now(),
      timers: [],
      announced: false,
      ended: new Set(),
      awaiting: new Set(),
      // Control and bulk past the cap mean a peer that reads nothing at all: it goes. Stream output past its share is
      // dropped per subscription instead (§3.1): the controller hears OUTPUT_GAP and the Host stops sending it.
      out: createLaneWriter(sock, {
        hardCap: lim.queuePerConn,
        onHardCap: () => sock.destroy(),
        replyCap: lim.replyPerConn,
        streamPerKey: lim.queuePerConn,
        streamTotal: lim.queuePerConn,
        onStreamOverflow: (sub, lost) => {
          c.ended.add(sub)
          toHost({ t: 'unsubscribe', conn: c.id, sub })
          sendTo(c, { t: 'output-gap', sub, firstSeq: lost.firstSeq, lastSeq: lost.lastSeq, code: 'OUTPUT_GAP' })
        }
      })
    }
    // Not signed in yet: its own budget, in all and per address (security audit SEC-2), not the signed-in one.
    const from = sock.remoteAddress ?? '?'
    const unauthed = [...conns.values()].filter((x) => x.state !== 'ready' && x.state !== 'closing')
    const perAddressFull = !localPeer(from) && unauthed.filter((x) => (x.sock.remoteAddress ?? '?') === from).length >= lim.unauthedPerAddress
    if (unauthed.length >= lim.unauthed || perAddressFull) {
      c.out.control(`${JSON.stringify({ t: 'error', code: 'RUNTIME_BUSY', message: 'too many connections are signing in at once; try again shortly' })}\n`)
      sock.end()
      setTimeout(() => sock.destroy(), 2000).unref()
      return
    }
    conns.set(c.id, c)
    c.timers.push(
      setTimeout(() => {
        if (c.state === 'new') refuse(c, 'REMOTE_TIMEOUT', 'no auth or redeem frame arrived in time')
      }, lim.firstFrameMs).unref()
    )
    keepBeat(c)
    sock.on(
      'data',
      createLineReader({
        maxLine: FRAME_CAP,
        onMessage: (v) => onControllerFrame(c, v),
        onBadLine: () => refuse(c, 'REMOTE_BAD_FRAME', 'a frame is one JSON object per line'),
        onHandlerError: () => refuse(c, 'REMOTE_BAD_FRAME', 'that frame could not be handled'),
        onOverflow: () => refuse(c, 'REMOTE_BAD_FRAME', 'a frame is at most 1 MiB')
      })
    )
    sock.once('close', () => {
      for (const t of c.timers) clearTimeout(t)
      clearInterval(c.beat)
      c.out.destroy()
      conns.delete(c.id)
      if (c.announced) toHost({ t: 'conn-closed', conn: c.id })
    })
  })
  server.on('tlsClientError', () => {})
  /** Open sockets per address, for `perAddress`. */
  const perAddress = new Map<string, number>()
  server.on('connection', (raw) => {
    const addr = raw.remoteAddress ?? '?'
    if (!localPeer(addr) && (perAddress.get(addr) ?? 0) >= lim.perAddress) {
      raw.destroy()
      return
    }
    perAddress.set(addr, (perAddress.get(addr) ?? 0) + 1)
    raw.once('close', () => {
      const n = (perAddress.get(addr) ?? 1) - 1
      if (n <= 0) perAddress.delete(addr)
      else perAddress.set(addr, n)
    })
    // An address whose attempts are all over a minute old is forgotten (Phase 3 minor), so a stream of addresses that
    // each try once does not grow the record for the Gateway's whole life.
    for (const [addr, times] of redeems) if (times.every((t) => now() - t >= 60_000)) redeems.delete(addr)
    const key = peerKey(raw)
    const timer = setTimeout(() => {
      handshaking.delete(key)
      raw.destroy()
    }, lim.firstFrameMs)
    timer.unref()
    handshaking.set(key, { raw, timer })
    raw.once('close', () => {
      clearTimeout(timer)
      if (handshaking.get(key)?.raw === raw) handshaking.delete(key)
    })
  })

  let port = o.port
  let closed = false
  const listening: net.Server[] = []
  /** Listens at one address, or says why not. What arrives there is served as what arrives at any other: the TLS server takes
   *  a plain socket as a connection. */
  const listenAt = (address: string): Promise<BindFailure | null> =>
    new Promise((resolve) => {
      const at = net.createServer((raw) => server.emit('connection', raw))
      at.maxConnections = lim.connections * 4
      at.once('error', (e: NodeJS.ErrnoException) => resolve({ code: bindCode(e), message: e.message }))
      at.listen(port, address, () => {
        at.removeAllListeners('error')
        at.on('error', () => {})
        if (closed) return void at.close(() => resolve(null))
        port = (at.address() as net.AddressInfo).port
        listening.push(at)
        resolve(null)
      })
    })
  // Each by itself (final review of Mobile M1): the address of a network a laptop has left must not take 127.0.0.1 down with
  // it, nor the phones' the computers'
  const sayAs = (name: 'gateway' | 'gateway-phones', address: string) => ({
    address,
    say: (failed: BindFailure | null) =>
      toHost(failed ? { t: `${name}-failed`, ...(name === 'gateway-phones' ? { address } : {}), ...failed } : { t: `${name}-ready`, port, address, fingerprint: o.identity.spkiSha256 })
  })
  const places: Array<{ address: string; say(failed: BindFailure | null): void }> = [sayAs('gateway', o.listen), ...phonesAt.map((a) => sayAs('gateway-phones', a))]
  if (!HAS_LOOPBACK.has(o.listen))
    places.push({
      address: '127.0.0.1',
      say: (failed) => {
        if (failed) o.log?.(`gateway: cannot also listen on 127.0.0.1:${port} (${failed.code}); computers that come through SSH cannot connect`)
      }
    })
  const tried: Array<(typeof places)[number] & { failed: BindFailure | null }> = []
  for (const p of places) tried.push({ ...p, failed: await listenAt(p.address) })
  for (const p of tried) p.say(p.failed)
  if (listening.length === 0) return { error: tried[0].failed! }

  let retry: ReturnType<typeof setTimeout> | undefined
  const tryAgain = (): void => {
    if (closed || tried.every((p) => p.failed === null)) return
    retry = setTimeout(async () => {
      for (const p of tried) {
        const was = p.failed
        if (was === null) continue
        p.failed = await listenAt(p.address)
        if (closed) return
        if (p.failed?.code !== was.code) p.say(p.failed)
      }
      tryAgain()
    }, lim.rebindMs)
    retry.unref()
  }
  tryAgain()

  return {
    address: o.listen,
    port,
    close: async () => {
      closed = true
      clearTimeout(retry)
      for (const c of conns.values()) c.sock.destroy()
      // One whose handshake ended after this would be nobody's, and its peer would wait for an answer that never comes
      for (const { raw } of handshaking.values()) raw.destroy()
      await Promise.all(listening.map((s) => new Promise<void>((done) => s.close(() => done()))))
    },
    stats: () => ({ redeemAddresses: redeems.size })
  }
}

/**
 * The hidden `astera runtime gateway --listen <addr> --port <n> [--phones <addr,…>]` the Host spawns (design §2.3). It reads the
 * identity, never makes one (`astera runtime start` does), serves until its stdin ends or it is told to stop, and
 * answers through the link only: its stdout is the link, so nothing else may be printed there.
 */
export async function runRuntimeGateway(o: {
  argv: string[]
  profileDir: string
  stdin: Readable
  stdout: Writable
  onStop?(stop: () => void): void
}): Promise<number> {
  const flag = (name: string): string | undefined => {
    const i = o.argv.indexOf(name)
    return i >= 0 ? o.argv[i + 1] : undefined
  }
  const listen = flag('--listen') ?? '127.0.0.1'
  const phones = flag('--phones')?.split(',')
  const port = Number(flag('--port') ?? '47831')
  if (!Number.isInteger(port) || port < 0 || port > 65535 || listen === '') return 2
  const failed = (code: string, message: string): number => {
    o.stdout.write(`${JSON.stringify({ t: 'gateway-failed', code, message })}\n`)
    return 1
  }
  let identity: Awaited<ReturnType<typeof loadIdentity>>
  try {
    identity = await loadIdentity(openSecretStore({ dir: path.join(o.profileDir, 'remote'), profileDir: o.profileDir }))
  } catch (e) {
    if (e instanceof SecretFileUnsafe) return failed('IDENTITY_UNSAFE', e.message)
    return failed('IDENTITY_UNREADABLE', e instanceof Error ? e.message : String(e))
  }
  if (!identity) return failed('IDENTITY_UNREADABLE', 'this machine has no Runtime identity yet; run `astera runtime start`')
  let broken = false
  let stop = (): void => {}
  const stopped = new Promise<void>((resolve) => (stop = resolve))
  // A Host that is gone closes the pipe, and the next write fails with EPIPE (Phase 3 minor): the Gateway leaves with 1
  // instead of crashing on an unhandled 'error'.
  o.stdout.on('error', () => {
    broken = true
    stop()
  })
  const gw = await startGateway({
    identity,
    listen,
    ...(phones ? { phones } : {}),
    port,
    log: (m) => void process.stderr.write(`${m}\n`),
    link: { input: o.stdin, output: o.stdout },
    onLinkBroken: () => {
      broken = true
      stop()
    }
  })
  if ('error' in gw) return 1
  // The Host may already be gone by now: its end of stdin closed while this was still binding.
  if (o.stdin.readableEnded || o.stdin.destroyed) stop()
  o.stdin.once('end', stop)
  o.stdin.once('close', stop)
  o.onStop?.(stop)
  o.stdin.resume()
  await stopped
  await gw.close()
  return broken ? 1 : 0
}
