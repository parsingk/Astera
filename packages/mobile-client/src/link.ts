// One computer's connection (Mobile M2 design §6): it signs in, says how it stands, and comes back by itself. How it stands
// is said of the connection alone: a computer that cannot be reached goes on with its work, and nothing here says otherwise.
import type { ControllerFrame } from '../../../src/core/remote/frames'
import { PHONE_PROTOCOL, phoneAuthText, type ProtocolRange } from '../../../src/core/remote/phoneText'
import { olderSide, type Computer } from './pair'
import type { Platform } from './platform'
import { openConn, passed, reach, REACH_MS, type Conn, type PhoneIn } from './wire'

/** What the computer says of itself and of this phone at a sign-in. */
export type Ready = Omit<Extract<PhoneIn, { t: 'phone-ready' }>, 't'>

export type LinkState =
  | { at: 'off' }
  | { at: 'connecting' }
  | { at: 'signing-in' }
  | { at: 'live'; ready: Ready }
  /** `off`: phones are not let in there now. `failed`: the computer, or this phone, could not do its part of the sign-in. */
  | { at: 'waiting'; why: 'lost' | 'unreachable' | 'off' | 'busy' | 'failed'; until: number }
  | { at: 'ended'; why: 'not-paired' | 'phone-older' | 'computer-older' | 'other-computer' }

const WAITS_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000]
/** Off the screen it goes on from there: the last is a quarter of an hour at the most. */
const REST_WAITS_MS = [...WAITS_MS, 60_000, 120_000, 240_000, 480_000, 720_000]
/** A connection that held this long was a good one, and the waits start over: one that is lost on the way every minute, as in
 *  a train, is not made to wait longer each time. */
const HELD_MS = 10_000
const SIGN_IN_MS = 30_000

export interface Link {
  /** Connects, and stays connected until `stop`. */
  start(): void
  stop(): void
  /** Tries at once instead of at the next wait's end, or again where it had ended and an update may have helped. */
  now(): void
  /** Leaves the connection it has, or waits for, for a new one: the phone is on another network. */
  again(): void
  /** Off the screen, and connected still: seldom pinged, and a try is made less and less often. Back on it, one is made at once. */
  rest(on: boolean): void
  /** Looks by the clock at what the timers would have said: they stand still while the phone sleeps. */
  check(): void
  state(): LinkState
  /** Whether it went: only while it is live. */
  send(f: ControllerFrame): boolean
}

export function createLink(o: {
  computer: Computer
  version: string
  platform: Platform
  /** 0 to 1, for how much sooner or later than its time a try is made: many phones do not come back in one moment. */
  chance?: () => number
  onState(s: LinkState): void
  onFrame(f: PhoneIn): void
  /** This address worked. */
  onAddress(address: string): void
}): Link {
  const { computer, platform } = o
  const chance = o.chance ?? Math.random
  let addresses = [...computer.addresses]
  let state: LinkState = { at: 'off' }
  let conn: Conn | null = null
  let tries = 0
  let liveAt = 0
  let triedAt = 0
  let resting = false
  /** The try going on: what an earlier one still brings is not heard. */
  let turn = 0
  let stopTimer = (): void => {}

  const enter = (s: LinkState): void => {
    state = s
    o.onState(s)
  }
  /** Ends what is going on, whatever it is. */
  const drop = (): void => {
    turn++
    stopTimer()
    conn?.close()
    conn = null
  }
  const wait = (why: Extract<LinkState, { at: 'waiting' }>['why']): void => {
    if (state.at === 'live' && platform.now() - liveAt >= HELD_MS) tries = 0
    drop()
    const waits = resting ? REST_WAITS_MS : WAITS_MS
    const ms = Math.round(waits[Math.min(tries++, waits.length - 1)] * (0.75 + chance() / 2))
    stopTimer = platform.after(ms, () => void connect())
    enter({ at: 'waiting', why, until: platform.now() + ms })
  }
  const end = (why: Extract<LinkState, { at: 'ended' }>['why']): void => {
    drop()
    enter({ at: 'ended', why })
  }
  /** The computer said why it will not have this connection, or not any more. */
  const refused = (f: { code: string; protocol?: ProtocolRange }): void => {
    switch (f.code) {
      case 'PHONE_NOT_PAIRED':
        return end('not-paired')
      case 'PHONE_PROTOCOL':
        return end(f.protocol ? olderSide(f.protocol) : 'computer-older')
      case 'PHONE_OFF':
        return wait('off')
      case 'RUNTIME_BUSY':
        return wait('busy')
      case 'PHONE_GRANT_CHANGED':
        // It learns the new one by signing in again. Told so with no sign-in between, it would go round without a pause
        return state.at === 'live' ? void connect() : wait('lost')
      default:
        return wait(state.at === 'live' ? 'lost' : 'failed')
    }
  }

  const connect = async (): Promise<void> => {
    drop()
    const mine = turn
    triedAt = platform.now()
    enter({ at: 'connecting' })
    let others = 0
    for (const address of addresses) {
      const wire = await reach(platform, { address, port: computer.port, pin: computer.pin })
      if (mine !== turn) return typeof wire === 'string' ? undefined : wire.close()
      if (typeof wire !== 'string') return signIn(wire, address)
      if (wire === 'other-computer') others++
    }
    if (others === addresses.length) end('other-computer')
    else wait('unreachable')
  }

  const signIn = (wire: Parameters<typeof openConn>[0]['wire'], address: string): void => {
    const mine = turn
    const prove = async (nonce: string): Promise<void> => {
      const signature = await platform.keys.sign(computer.keyId, phoneAuthText({ fingerprint: computer.pin, device: computer.device, nonce }))
      if (mine === turn) conn?.send({ t: 'phone-proof', signature, client: { version: o.version } })
    }
    const onFrame = (f: PhoneIn): void => {
      if (mine !== turn) return
      if (state.at === 'live') return o.onFrame(f)
      if (f.t === 'phone-refused') return refused(f)
      if (f.t === 'phone-challenge') return void prove(f.nonce).catch(() => mine === turn && wait('failed'))
      if (f.t !== 'phone-ready') return
      if (f.runtimeId !== computer.runtimeId) return end('other-computer')
      stopTimer()
      addresses = [address, ...addresses.filter((a) => a !== address)]
      liveAt = platform.now()
      if (resting) conn?.rest(true)
      o.onAddress(address)
      const { t: _t, ...ready } = f
      enter({ at: 'live', ready })
    }
    conn = openConn({ wire, platform, onFrame, onEnd: (e) => mine === turn && (e.why === 'closed' ? refused(e) : wait('lost')) })
    stopTimer = platform.after(SIGN_IN_MS, () => wait('lost'))
    enter({ at: 'signing-in' })
    conn.send({ t: 'phone-hello', device: computer.device, protocol: PHONE_PROTOCOL })
  }

  const now = (): void => {
    if (state.at === 'waiting' || (state.at === 'ended' && state.why !== 'not-paired')) void connect()
  }
  const again = (): void => {
    if (state.at === 'off' || (state.at === 'ended' && state.why === 'not-paired')) return
    tries = 0
    void connect()
  }

  return {
    start: () => {
      if (state.at === 'off') void connect()
    },
    stop: () => {
      drop()
      if (state.at !== 'off') enter({ at: 'off' })
    },
    now,
    again,
    rest: (on) => {
      if (resting === on) return
      resting = on
      if (state.at === 'live') conn?.rest(on)
      else if (state.at === 'waiting' && !on) again()
    },
    check: () => {
      if (state.at === 'waiting') now()
      else if (state.at === 'live' && conn?.quiet()) again()
      else if ((state.at === 'connecting' || state.at === 'signing-in') && passed(platform.now() - triedAt, addresses.length * REACH_MS + SIGN_IN_MS)) again()
    },
    state: () => state,
    send: (f) => {
      if (state.at !== 'live' || !conn) return false
      conn.send(f)
      return true
    }
  }
}
