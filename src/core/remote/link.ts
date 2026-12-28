// The controller link (remote runtime design §2.8, §3.2, §3.9, N14): one paired Runtime, as the CLI, MCP and later the
// Desktop reach it. Pinned TLS and the `auth` frame come from client.ts; this adds what a controller needs on top:
// the protocol check on `hello`, a reply deadline, reconnect with backoff, and the one retry rule that keeps a change
// from running twice.
//
// **The retry rule (§3.9).** A call that carries a request id is a change. Sent once with no `retry`; if its
// connection is lost before the reply, it is sent again on a new connection with the same id and `retry: true`. The
// Runtime then replays the receipt of the first attempt, or answers RUNTIME_OUTCOME_UNKNOWN when it has none (the
// first attempt never arrived, or the Runtime restarted): never a second run. A read carries no id and is simply sent
// again. A call that cannot be sent again within `reconnectForMs` answers RUNTIME_OUTCOME_UNKNOWN when a change may
// have arrived, and RUNTIME_OFFLINE otherwise.
//
// Nothing here throws: every failure is a RemoteError value with its §3.10 code.
import path from 'node:path'
import { connectRuntime, RemoteError, type CallReply, type RuntimeLink } from './client'
import type { RuntimeProfile, SshRoute } from '../runtimes/registry'
import { GATEWAY_PROTOCOL, type ClientInfo, type HelloFrame, type RemoteCheckpoint, type RemotePtyEvent, type SubscriptionFrame } from './frames'

export interface RemoteTarget {
  runtimeId: string
  address: string
  port: number
  fingerprint: string
  token: string
  /** Reached through `ssh -W` (managed SSH design §4); `address` and `port` are then the Gateway's on the server. Null:
   *  the profile's route does not read, and nothing is dialled. */
  ssh?: SshTarget | null
}

/** A profile's SSH route with the file Astera pins host keys in. */
export interface SshTarget extends SshRoute {
  knownHostsFile: string
}

/** Where Astera keeps the host keys the person confirmed (managed SSH design §2): never the person's own known_hosts. */
export const sshKnownHostsFile = (profileDir: string): string => path.join(profileDir, 'runtimes', 'ssh_known_hosts')

/** The one way a caller turns a paired Runtime into a link target, so a profile saved with SSH is never dialled at its
 *  address, which is the server's own loopback (managed SSH design goal 2). */
export function targetOf(p: RuntimeProfile, token: string, profileDir: string): RemoteTarget {
  const t: RemoteTarget = { runtimeId: p.runtimeId, address: p.address, port: p.port, fingerprint: p.fingerprint, token }
  if (p.ssh === null) t.ssh = null
  else if (p.ssh !== undefined) t.ssh = { ...p.ssh, knownHostsFile: sshKnownHostsFile(profileDir) }
  return t
}

export type RemoteAnswer = CallReply

export interface RemoteLink {
  /** The last `hello` this link read, or null before the first connection. */
  hello(): HelloFrame | null
  /** `request` makes the call a change (§3.9). `retry` says the caller is resending one whose answer it lost (`--retry`,
   *  R3 gap 3): it goes as a retry from its first send, and to a Runtime without `remote.retry` it is refused before
   *  anything is sent. Never rejects. */
  call(cmd: string, args: Record<string, unknown>, o?: { request?: string; retry?: true; timeoutMs?: number }): Promise<RemoteAnswer | RemoteError>
  /** A pty's output (§3.7), kept going across gaps and reconnects. `onReset` gets a checkpoint: the view resets, writes
   *  `state`, then `pending`. `onEvents` gets each event once, in seq order. `onGone` says the Runtime refused it (no such
   *  pty, a missing capability, the subscription budget) or the link ended for good. Returns the unsubscribe. */
  subscribe(pty: string, h: PtyStreamHandlers): () => void
  close(): void
}

export interface PtyStreamHandlers {
  onReset(c: RemoteCheckpoint): void
  onEvents(events: RemotePtyEvent[]): void
  onGone?(code: string, message: string, reason?: string): void
  /** The stream's connection dropped (`down`; the link is reconnecting it) or it is answered again (`up`). Not called
   *  for the first subscription (Phase 9b review I1: a tab says it is reconnecting meanwhile). */
  onLinkState?(state: 'down' | 'up'): void
}

/** The waits before each reconnect (N14): 1 s, 2 s, 5 s, 10 s, then 30 s, each with jitter of plus or minus half. */
export const RECONNECT_STEPS_MS = [1000, 2000, 5000, 10_000, 30_000]
/** The waits before a stream subscribes again after a gap or a hole that came soon after the last one (second pass
 *  RR-2): the first goes at once; on a link too slow for the output, each new subscription overflowed again and the
 *  Host serialised a checkpoint per cycle. */
export const GAP_WAITS_MS = [250, 1000, 5000]
/** A gap this long after the last one starts the waits again. */
const GAP_CALM_MS = 30_000
const RECONNECT_CAP_MS = 30_000
/** How long a call waits for its reply. Waiting commands pass their own. */
export const DEFAULT_CALL_TIMEOUT_MS = 60_000
/** How long a lost call keeps trying to reach the Runtime again before it gives up. */
export const DEFAULT_RECONNECT_FOR_MS = 60_000
/** How long one connect and sign-in may take before the Runtime counts as not answering. */
export const DEFAULT_CONNECT_TIMEOUT_MS = 10_000
/** How long a connection with no call in flight and no stream is kept before it is closed (final review I-3): an MCP
 *  server lives as long as its agent session, and a pairing holds a few connections at most. The next call opens one. */
export const DEFAULT_IDLE_MS = 2 * 60_000

/** Codes after which another try cannot help: the Runtime said who it is not, or that it does not know this
 *  controller, or speaks another protocol. */
// A server that refuses the SSH forward (managed SSH design §5) refuses it again: final, as a changed key is.
const FINAL = new Set(['RUNTIME_IDENTITY_CHANGED', 'RUNTIME_AUTH_FAILED', 'RUNTIME_PROTOCOL_MISMATCH', 'RUNTIME_PERMISSION_DENIED'])

/** What `mayDial` refuses with: this computer disconnected from the Runtime on purpose (remote status design §7.8). */
const DISCONNECTED = 'RUNTIME_DISCONNECTED'

const asRemoteError = (e: unknown, fallback: string): RemoteError => {
  if (e instanceof RemoteError) return e
  const code = (e as { code?: unknown } | null)?.code
  const message = e instanceof Error ? e.message : String(e)
  return new RemoteError(code === 'RUNTIME_IDENTITY_CHANGED' ? code : fallback, message)
}

export function openRemoteLink(a: {
  target: RemoteTarget
  client: ClientInfo
  connect?: typeof connectRuntime
  sleep?(ms: number): Promise<void>
  random?(): number
  reconnectForMs?: number
  /** How long one connect and sign-in may take; DEFAULT_CONNECT_TIMEOUT_MS when left out. */
  connectTimeoutMs?: number
  /** How long an idle connection is kept; DEFAULT_IDLE_MS when left out. */
  idleMs?: number
  now?(): number
  /** Each connection's hello, once, after the protocol and identity checks passed (remote governance design §4.1).
   *  Must not throw. */
  onHello?(h: HelloFrame): void
  /** Asked before every dial (remote status design §7.8): the refusal when this computer disconnected from the
   *  Runtime since the link was made, so a call in flight does not dial again after its connection drops. A check
   *  that throws stops nothing: whoever made the link checked when the command started. */
  mayDial?(): Promise<RemoteError | null>
}): RemoteLink {
  const connect = a.connect ?? connectRuntime
  const sleep = a.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const random = a.random ?? Math.random
  const now = a.now ?? Date.now
  const reconnectForMs = a.reconnectForMs ?? DEFAULT_RECONNECT_FOR_MS
  const connectTimeoutMs = a.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
  const { target } = a
  const idleMs = a.idleMs ?? DEFAULT_IDLE_MS
  /** Calls in flight, and the timer that closes the connection once none is and no stream is kept. */
  let busy = 0
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  const armIdle = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
    if (closed || busy > 0 || streams.size > 0 || current === null) return
    idleTimer = setTimeout(() => {
      idleTimer = null
      if (!closed && busy === 0 && streams.size === 0 && current !== null) drop(current)
    }, idleMs)
    idleTimer.unref?.()
  }

  let live: Promise<RuntimeLink | RemoteError> | null = null
  let lastHello: HelloFrame | null = null
  let closed = false
  /** Each subscription: its pty, the last seq handed on (null before a checkpoint or a replay), the boot it was on,
   *  and the connection it is subscribed on now. */
  type Stream = {
    id: string
    pty: string
    h: PtyStreamHandlers
    lastSeq: number | null
    bootId: string | null
    on: RuntimeLink | null
    down?: boolean
    /** Gaps in a row, each within GAP_CALM_MS of the last, and when the last was. */
    gaps?: number
    gapAt?: number
    /** Waiting out a gap: frames of the old subscription are not applied. */
    waiting?: boolean
    /** Rises with every subscription and every gap wait: a wait that ends after either is stale and does nothing
     *  (final review I1: a wait the connection dropped under left the stream `waiting` on its new subscription). */
    epoch?: number
  }
  const streams = new Map<string, Stream>()
  let streamN = 0
  /** Connections that closed before any stream on them was answered, in a row: each waits longer (review I4). */
  let dropStreak = 0

  /** How the person knows this Runtime: over SSH the address is the server's own loopback, which names nothing here. */
  const where = target.ssh ? `${target.ssh.destination} (over SSH)` : `${target.address}:${target.port}`
  const open = async (): Promise<RuntimeLink | RemoteError> => {
    const refused = a.mayDial ? await a.mayDial().catch(() => null) : null
    if (refused) return refused
    // A route that does not read is never replaced by a direct dial (managed SSH design, anti-goals).
    if (target.ssh === null)
      return new RemoteError('RUNTIME_NOT_FOUND', `the SSH route saved for ${target.runtimeId} cannot be read; pair it again with astera runtimes add --ssh`)
    let link: RuntimeLink
    try {
      // Bounded (review I3): a blackholed address would otherwise hold the call for the OS's whole SYN wait.
      const c = connect({ host: target.address, port: target.port, pin: target.fingerprint, ...(target.ssh && { ssh: target.ssh }) })
      const got = await new Promise<RuntimeLink | 'timeout'>((resolve, reject) => {
        const t = setTimeout(() => resolve('timeout'), connectTimeoutMs)
        c.then(
          (l) => (clearTimeout(t), resolve(l)),
          (e) => (clearTimeout(t), reject(e))
        )
      })
      if (got === 'timeout') {
        void c.then((l) => l.close(), () => {})
        return new RemoteError('RUNTIME_OFFLINE', `the Runtime at ${where} did not answer within ${Math.round(connectTimeoutMs / 1000)} s`)
      }
      link = got
    } catch (e) {
      return asRemoteError(e, 'RUNTIME_OFFLINE')
    }
    try {
      // The sign-in is bounded by the same deadline (second pass RR-6): a Host that never answers `auth` held every call.
      const h = await new Promise<Awaited<ReturnType<RuntimeLink['auth']>> | 'timeout'>((resolve, reject) => {
        const t = setTimeout(() => resolve('timeout'), connectTimeoutMs)
        link.auth(target.token, a.client).then(
          (v) => (clearTimeout(t), resolve(v)),
          (e) => (clearTimeout(t), reject(e))
        )
      })
      if (h === 'timeout') {
        link.close()
        return new RemoteError('RUNTIME_OFFLINE', `the Runtime at ${where} did not finish signing in within ${Math.round(connectTimeoutMs / 1000)} s`)
      }
      if (h.gatewayProtocol !== GATEWAY_PROTOCOL) {
        link.close()
        return new RemoteError(
          'RUNTIME_PROTOCOL_MISMATCH',
          `the Runtime speaks remote protocol ${h.gatewayProtocol} and this build speaks ${GATEWAY_PROTOCOL}; update the older side`
        )
      }
      // The pinned key matched, but the Runtime names itself another id (remote governance design §4.4): a reinstall
      // that kept the key, or another Runtime behind it. Final, like a changed key.
      if (h.runtimeId !== target.runtimeId) {
        link.close()
        return new RemoteError(
          'RUNTIME_IDENTITY_CHANGED',
          `the Runtime at ${where} says it is ${h.runtimeId}, and this computer paired ${target.runtimeId}; pair it again if it was reinstalled`
        )
      }
      lastHello = h
      a.onHello?.(h)
    } catch (e) {
      link.close()
      return asRemoteError(e, 'RUNTIME_OFFLINE')
    }
    void link.closed.then(() => {
      if (current === link) {
        current = null
        live = null
      }
      // Every stream on this connection subscribes again from where it was, on the next one (§3.7, N11).
      for (const s of streams.values())
        if (s.on === link) {
          s.on = null
          if (!closed && !s.down) {
            s.down = true
            s.h.onLinkState?.('down')
          }
        }
      if (!closed && streams.size > 0) void resubscribeAll(++dropStreak)
    })
    return link
  }
  const ensure = (): Promise<RuntimeLink | RemoteError> => {
    if (live === null) {
      const p = open()
      live = p
      void p.then((l) => {
        if (live !== p) return
        if (l instanceof RemoteError) live = null
        else {
          current = l
          // A connection is up: streams waiting out a backoff need not (second pass RR-3).
          wake()
        }
      })
    }
    return live
  }
  /** The connection `live` resolved to, so a drop forgets it in the same turn: the retry right after must not be
   *  handed the dead one again. */
  let current: RuntimeLink | null = null
  const drop = (link: RuntimeLink): void => {
    link.close()
    if (current === link) {
      current = null
      live = null
    }
  }
  const onStreamFrame = (s: Stream, link: RuntimeLink, f: SubscriptionFrame): void => {
    if (streams.get(s.id) !== s || s.on !== link || s.waiting) return
    switch (f.t) {
      case 'subscribed':
        s.bootId = f.bootId
        dropStreak = 0
        if (s.down) {
          s.down = false
          s.h.onLinkState?.('up')
        }
        return
      case 'checkpoint':
        s.lastSeq = f.checkpoint.watermark
        s.h.onReset(f.checkpoint)
        return
      case 'pty-out': {
        // Nothing at or below what was handed on: a replay can overlap what came before it.
        const fresh = s.lastSeq === null ? f.events : f.events.filter((e) => e.seq > (s.lastSeq as number))
        if (fresh.length === 0) return
        // An event that does not follow the last one means a hole (review I5): applying it would show a wrong screen
        // with no way back. Not applied; the stream is asked for again from where the view is.
        if (s.lastSeq !== null && fresh[0].seq !== s.lastSeq + 1) return again(s, link)
        s.lastSeq = fresh[fresh.length - 1].seq
        s.h.onEvents(fresh)
        return
      }
      case 'output-gap':
        // The stream ended behind its budget: again from the last seq handed on, on the same connection.
        return again(s, link)
      case 'sub-error':
        streams.delete(s.id)
        s.h.onGone?.(f.code, f.message)
        return
    }
  }
  /** Subscribes `s` again after a gap or a hole: at once the first time, then after GAP_WAITS_MS while they keep coming. */
  const again = (s: Stream, link: RuntimeLink): void => {
    const t = now()
    const n = s.gapAt !== undefined && t - s.gapAt < GAP_CALM_MS ? (s.gaps ?? 0) + 1 : 0
    s.gaps = n
    s.gapAt = t
    if (n === 0) return start(s, link)
    s.waiting = true
    const mine = (s.epoch = (s.epoch ?? 0) + 1)
    void sleep(GAP_WAITS_MS[Math.min(n - 1, GAP_WAITS_MS.length - 1)]).then(() => {
      if (s.epoch !== mine) return
      s.waiting = false
      if (!closed && streams.get(s.id) === s && s.on === link) start(s, link)
    })
  }
  const start = (s: Stream, link: RuntimeLink): void => {
    if (!link.subscribe) {
      streams.delete(s.id)
      s.h.onGone?.('RUNTIME_CAPABILITY_MISSING', 'this connection does not stream pty output')
      return
    }
    s.on = link
    // A new subscription ends any gap wait still running: its frames are this stream's now.
    s.waiting = false
    s.epoch = (s.epoch ?? 0) + 1
    link.subscribe(s.id, s.pty, { ...(s.lastSeq !== null ? { fromSeq: s.lastSeq + 1 } : {}), ...(s.bootId !== null ? { bootId: s.bootId } : {}) }, (f) =>
      onStreamFrame(s, link, f)
    )
  }
  /** Ends the resubscribe loop's backoff early: a new stream, or a connection that came up (second pass RR-3). */
  let wakeUp: (() => void) | null = null
  const wake = (): void => {
    const w = wakeUp
    wakeUp = null
    w?.()
  }
  const nap = (ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
      wakeUp = resolve
      void sleep(ms).then(() => {
        if (wakeUp === resolve) wakeUp = null
        resolve()
      })
    })
  /** Subscribes every stream that has no connection, waiting out the reconnect backoff; ends only when every stream is
   *  subscribed, gone, or the link closed. */
  let resubscribing = false
  const resubscribeAll = async (i: number): Promise<void> => {
    if (resubscribing) return
    resubscribing = true
    try {
      // After a drop, wait first: a connection that closes as soon as it is subscribed must not spin.
      if (i > 0) await nap(backoff(i - 1))
      for (let tries = i; !closed && [...streams.values()].some((s) => s.on === null); tries++) {
        const link = await ensure()
        if (!(link instanceof RemoteError)) {
          // A Runtime from before Phase 8 has no subscriptions, and an unknown frame would close the connection.
          const caps = lastHello?.capabilities ?? []
          if (!caps.includes('pty.seq') || !caps.includes('pty.checkpoint')) {
            for (const s of [...streams.values()]) {
              streams.delete(s.id)
              s.h.onGone?.('RUNTIME_CAPABILITY_MISSING', 'this Runtime does not stream pty output; update Astera there')
            }
            return
          }
          for (const s of streams.values()) if (s.on === null) start(s, link)
          return
        }
        if (FINAL.has(link.code) || link.code === DISCONNECTED) {
          for (const s of [...streams.values()]) {
            streams.delete(s.id)
            s.h.onGone?.(link.code, link.message, link.reason)
          }
          return
        }
        // A stream that never got a connection says so too (second pass RR-1): its tab showed nothing at all.
        for (const s of streams.values())
          if (s.on === null && !s.down) {
            s.down = true
            s.h.onLinkState?.('down')
          }
        await nap(backoff(tries))
      }
    } finally {
      resubscribing = false
    }
  }

  const backoff = (i: number): number =>
    Math.min(RECONNECT_CAP_MS, Math.round(RECONNECT_STEPS_MS[Math.min(i, RECONNECT_STEPS_MS.length - 1)] * (0.5 + random())))

  const withDeadline = (p: Promise<CallReply>, ms: number): Promise<CallReply | 'timeout'> =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => resolve('timeout'), ms)
      p.then(
        (v) => {
          clearTimeout(t)
          resolve(v)
        },
        (e) => {
          clearTimeout(t)
          reject(e)
        }
      )
    })

  const callOnce = async (cmd: string, args: Record<string, unknown>, o: { request?: string; retry?: true; timeoutMs?: number }): Promise<RemoteAnswer | RemoteError> => {
    const request = o.request
    const timeoutMs = o.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS
    /** Set at each loss (review I1): the window to reach the Runtime again runs from when it was lost. */
    let deadline = 0
    /** Whether this change may have reached the Runtime: then a lost reply is OUTCOME_UNKNOWN, never OFFLINE. A resend
     *  the caller asked for (`retry`) may have, from the start. */
    let sent = o.retry === true && request !== undefined
    /** Whether this call lost a connection. Until it has, a Runtime that cannot be reached is OFFLINE at once
     *  (review I3): there is nothing in flight to recover, and a person waits on the answer. */
    let losses = 0
    let tries = 0
    const unknown = (why: string): RemoteError =>
      new RemoteError('RUNTIME_OUTCOME_UNKNOWN', `the answer to ${cmd} was lost and the Runtime cannot say whether it ran: ${why}`)
    for (;;) {
      if (closed) return new RemoteError('RUNTIME_OFFLINE', 'the link to the Runtime is closed')
      const link = await ensure()
      if (link instanceof RemoteError) {
        // Disconnected on purpose meanwhile: no further try. A change that was sent keeps its request id for the person
        if (link.code === DISCONNECTED) return sent && request !== undefined ? unknown(link.message) : link
        if (FINAL.has(link.code) || losses === 0) return sent && request !== undefined && !FINAL.has(link.code) ? unknown(link.message) : link
        if (now() >= deadline) return sent && request !== undefined ? unknown(link.message) : link
        await sleep(backoff(tries++))
        continue
      }
      // A Runtime that cannot answer a retry would run it as a first attempt: refused before it is sent (R3 gap 3)
      if (o.retry === true && request !== undefined && !(lastHello?.capabilities ?? []).includes('remote.retry'))
        return new RemoteError('RUNTIME_CAPABILITY_MISSING', 'this Runtime cannot tell a retry from a first attempt; update Astera there, or check with astera requests show before sending it again')
      const co = request === undefined ? undefined : { request, ...(sent ? { retry: true as const } : {}) }
      let r: CallReply | 'timeout'
      const wasSent: boolean = sent
      try {
        sent = sent || request !== undefined
        r = await withDeadline(co ? link.call(cmd, args, co) : link.call(cmd, args), timeoutMs)
      } catch (e) {
        const err = asRemoteError(e, 'RUNTIME_OFFLINE')
        // The Runtime's own refusal of this call (busy, too large) is its answer (review C1: told apart by `lost`,
        // never by the code, since a connection the Gateway closes carries the code it closed with).
        if (!err.lost) return err
        if (err.unsent) sent = wasSent
        drop(link)
        // A revocation closes the connection: final, and a change sent on it keeps its request id for the person.
        if (err.code === 'RUNTIME_AUTH_FAILED') return err
        if (losses++ === 0) {
          deadline = now() + reconnectForMs
          continue
        }
        if (now() >= deadline)
          return request !== undefined ? unknown('the connection kept closing') : new RemoteError('RUNTIME_OFFLINE', `the connection to the Runtime kept closing during ${cmd}`)
        await sleep(backoff(tries++))
        continue
      }
      if (r === 'timeout') {
        // The connection stays (second pass RR-8): one slow call closed it, resetting every stream on it. A link that is
        // half-open is the heartbeat's to find (client.ts).
        return new RemoteError('REMOTE_TIMEOUT', `the Runtime did not answer ${cmd} within ${Math.round(timeoutMs / 1000)} s; it may still finish`)
      }
      // A retry that finds its own first attempt still running (§3.9: 409, naming this request) asks again until that
      // attempt is done and its receipt can be replayed, within the window the loss opened.
      const b = r.body as { requestId?: unknown; code?: unknown } | null
      // The "may or may not have run" 409 names the request too, with its code: that one is an answer.
      if (co?.retry === true && r.status === 409 && b?.requestId === request && b?.code === undefined && now() < deadline) {
        await sleep(backoff(tries++))
        continue
      }
      return r
    }
  }

  return {
    hello: () => lastHello,
    subscribe: (pty, h) => {
      const s: Stream = { id: `s${++streamN}`, pty, h, lastSeq: null, bootId: null, on: null }
      streams.set(s.id, s)
      wake()
      void resubscribeAll(0)
      return () => {
        if (!streams.delete(s.id)) return
        s.on?.unsubscribe?.(s.id)
        s.on = null
        armIdle()
      }
    },
    call: async (cmd, args, o = {}) => {
      busy++
      try {
        return await callOnce(cmd, args, o)
      } finally {
        busy--
        armIdle()
      }
    },
    close: () => {
      closed = true
      if (idleTimer) clearTimeout(idleTimer)
      const l = live
      live = null
      void l?.then((x) => {
        if (!(x instanceof RemoteError)) x.close()
      })
    }
  }
}
