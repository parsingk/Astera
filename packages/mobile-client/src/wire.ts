// One connection to a computer (Mobile M2 design §5): its lines read as frames, its pings answered, and one end, said once.
// What comes is not believed to be what this version expects: a frame is read field by field, and one that is not understood
// is passed over, so that a later Astera may say more.
import type { ControllerFrame, PhoneServerFrame, ServerFrame } from '../../../src/core/remote/frames'
import { savedGrant } from '../../../src/core/remote/phoneGrant'
import type { ProtocolRange } from '../../../src/core/remote/phoneText'
import { createJoiner } from './bytes'
import type { Platform, Wire } from './platform'

type ReadyFrame = Extract<PhoneServerFrame, { t: 'phone-ready' }>
/** What the computer sends that somebody here waits for. */
export type PhoneIn =
  | Extract<ServerFrame, { t: 'result' | 'error' | 'closing' }>
  | Exclude<PhoneServerFrame, { t: 'phone-refused' | 'phone-ready' }>
  /** An Astera from before there could be more than one address says none. */
  | (Omit<ReadyFrame, 'addresses'> & Partial<Pick<ReadyFrame, 'addresses'>>)
  | { t: 'phone-refused'; code: string; protocol?: ProtocolRange }

/** How a connection ended: the computer said why, it went, or nothing was heard for too long. */
export type End = { why: 'closed'; code: string } | { why: 'lost' } | { why: 'silent' }

/** The computer pings every 15 seconds; three of them unheard is a connection that is gone, as it has it too. */
export const SILENCE_MS = 45_000
/** At rest it pings every four minutes, and lets a phone go after ten. */
const REST_SILENCE_MS = 600_000
/** For the first word after a rest: what was a connection may be gone since. */
const WAKE_MS = 5_000

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): v is string => typeof v === 'string'
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

const range = (v: unknown): ProtocolRange | undefined => (isRecord(v) && num(v.min) && num(v.max) ? { min: v.min, max: v.max } : undefined)

export function readFrame(v: unknown): PhoneIn | null {
  if (!isRecord(v)) return null
  switch (v.t) {
    case 'result':
      return str(v.id) && num(v.status) ? { t: 'result', id: v.id, status: v.status, body: v.body, ...(v.replayed === true ? { replayed: true } : {}) } : null
    case 'error':
      return str(v.code) ? { t: 'error', code: v.code, message: str(v.message) ? v.message : '', ...(str(v.id) ? { id: v.id } : {}) } : null
    case 'closing':
      return str(v.code) ? { t: 'closing', code: v.code } : null
    case 'phone-waiting':
      return num(v.ms) && str(v.displayName) && str(v.platform) ? { t: 'phone-waiting', ms: v.ms, displayName: v.displayName, platform: v.platform } : null
    case 'phone-challenge':
      return str(v.nonce) && num(v.protocol) ? { t: 'phone-challenge', nonce: v.nonce, protocol: v.protocol } : null
    case 'phone-refused': {
      const protocol = range(v.protocol)
      return str(v.code) ? { t: 'phone-refused', code: v.code, ...(protocol ? { protocol } : {}) } : null
    }
    case 'phone-paired': {
      const grant = savedGrant(v.grant)
      return str(v.device) && str(v.runtimeId) && str(v.displayName) && grant ? { t: 'phone-paired', device: v.device, runtimeId: v.runtimeId, displayName: v.displayName, grant } : null
    }
    case 'phone-ready': {
      const grant = savedGrant(v.grant)
      const d = v.device
      if (!grant || !isRecord(d) || !str(d.id) || !str(d.name) || !num(v.protocol)) return null
      if (!str(v.runtimeId) || !str(v.displayName) || !str(v.version) || !str(v.bootId) || !str(v.platform) || !str(v.serverTime)) return null
      return {
        t: 'phone-ready', protocol: v.protocol, runtimeId: v.runtimeId, displayName: v.displayName, version: v.version, bootId: v.bootId,
        platform: v.platform, serverTime: v.serverTime, device: { id: d.id, name: d.name }, grant,
        ...(Array.isArray(v.addresses) && v.addresses.length > 0 && v.addresses.every(str) ? { addresses: v.addresses } : {})
      }
    }
    default:
      return null
  }
}

/** How long an address has to answer: one of a computer that sleeps, or of another network, may never. */
export const REACH_MS = 10_000

/** A connection to one address, or why there is none. One that opens after it was given up is closed. */
export function reach(platform: Pick<Platform, 'connect' | 'after'>, at: { address: string; port: number; pin: string }): Promise<Wire | 'other-computer' | 'unreachable'> {
  return new Promise((give) => {
    let open = true
    const end = (r: Wire | 'other-computer' | 'unreachable'): void => {
      open = false
      stop()
      give(r)
    }
    const stop = platform.after(REACH_MS, () => end('unreachable'))
    platform.connect(at).then(
      (wire) => (open ? end(wire) : wire.close()),
      (e: unknown) => open && end((e as { code?: unknown } | null)?.code === 'OTHER_COMPUTER' ? 'other-computer' : 'unreachable')
    )
  })
}

/** How long an address is waited for alone: one of a network the phone has left says nothing at all. */
export const ALONE_MS = 1_500

/** A connection to the first of a computer's addresses that answers, each tried once those before it failed or said nothing for
 *  a moment, or why there is none. One that answers later is closed. `wanted`: whether anybody waits for it still. */
export function reachAny(
  platform: Pick<Platform, 'connect' | 'after'>,
  { addresses, ...at }: { addresses: readonly string[]; port: number; pin: string },
  wanted: () => boolean
): Promise<{ wire: Wire; address: string } | 'other-computer' | 'unreachable'> {
  return new Promise((give) => {
    let open = true
    let tried = 0
    let others = 0
    let failed = 0
    let stop = (): void => {}
    const end = (r: { wire: Wire; address: string } | 'other-computer' | 'unreachable'): void => {
      open = false
      stop()
      give(r)
    }
    const next = (): void => {
      stop()
      if (!open) return
      if (tried === addresses.length || !wanted()) {
        if (failed === tried) end(others > 0 && others === addresses.length ? 'other-computer' : 'unreachable')
        return
      }
      const address = addresses[tried++]
      if (tried < addresses.length) stop = platform.after(ALONE_MS, next)
      void reach(platform, { address, ...at }).then((r) => {
        if (typeof r !== 'string') return open ? end({ wire: r, address }) : r.close()
        failed++
        if (r === 'other-computer') others++
        next()
      })
    }
    next()
  })
}

/** Whether it is longer ago than `ms`. Behind a clock that was set back it could have been any time. */
export const passed = (ago: number, ms: number): boolean => ago > ms || ago < 0

export interface Conn {
  send(f: ControllerFrame): void
  /** The phone goes off the screen and stays connected, or comes back. */
  rest(on: boolean): void
  /** Whether nothing was heard for too long, by the clock: while a phone sleeps no timer says so. */
  quiet(): boolean
  /** Closes it from here: nothing of it is heard after, its end included. */
  close(): void
}

export function openConn(o: { wire: Wire; platform: Pick<Platform, 'after' | 'now' | 'join'>; onFrame(f: PhoneIn): void; onEnd(e: End): void }): Conn {
  const joiner = createJoiner(undefined, o.platform.join)
  /** What came, in its order: while an answer is put together, all that came behind it waits. */
  const came: Array<() => void> = []
  let joining = false
  let open = true
  let silence = SILENCE_MS
  let heardAt = 0
  let stopSilence = (): void => {}
  const close = (): void => {
    open = false
    stopSilence()
    o.wire.close()
  }
  const end = (e: End): void => {
    if (!open) return
    close()
    o.onEnd(e)
  }
  const listen = (ms: number): void => {
    stopSilence()
    stopSilence = o.platform.after(ms, () => end({ why: 'silent' }))
  }
  const heard = (): void => {
    heardAt = o.platform.now()
    listen(silence)
  }
  const put = (text: string): void => {
    try {
      o.wire.send(text)
    } catch {
      end({ why: 'lost' })
    }
  }
  const inTurn = (run?: () => void): void => {
    if (run) came.push(run)
    while (!joining && came.length > 0) came.shift()!()
  }
  const line = (text: string): void => {
    if (!open) return
    let v: unknown
    try {
      v = JSON.parse(text)
    } catch {
      return
    }
    if (!isRecord(v)) return
    if (v.t === 'ping') return put('{"t":"pong"}')
    if (v.t === 'chunk') {
      if (!str(v.ref) || !num(v.i) || !num(v.n) || !str(v.data)) return
      const whole = joiner.add({ ref: v.ref, i: v.i, n: v.n, data: v.data })
      if (!(whole instanceof Promise)) return str(whole) ? line(whole) : undefined
      joining = true
      void whole.then((w) => {
        joining = false
        came.unshift(() => str(w) && line(w))
        inTurn()
      })
      return
    }
    const f = readFrame(v)
    if (f?.t === 'closing') return end({ why: 'closed', code: f.code })
    if (f) o.onFrame(f)
  }
  heard()
  o.wire.onLine((text) => {
    if (!open) return
    heard()
    inTurn(() => line(text))
  })
  o.wire.onEnd(() => inTurn(() => end({ why: 'lost' })))
  return {
    send: (f) => {
      if (open) put(JSON.stringify(f))
    },
    rest: (on) => {
      if (!open) return
      silence = on ? REST_SILENCE_MS : SILENCE_MS
      listen(on ? silence : WAKE_MS)
      put(JSON.stringify({ t: 'phone-rest', on }))
      if (!on) put('{"t":"ping"}')
    },
    quiet: () => passed(o.platform.now() - heardAt, silence),
    close
  }
}
