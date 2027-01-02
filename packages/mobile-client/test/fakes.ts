// What the package is given in its tests: a clock that stands still until it is moved, a store in memory that keeps the order
// of what was done, and a wire whose other end is the test.
import type { Platform, Wire } from '../src/platform'

/** Lets everything that waits on a promise already kept go on. */
export const settled = async (): Promise<void> => {
  for (let i = 0; i < 30; i++) await Promise.resolve()
}

export function fakeClock(at = Date.parse('2026-12-30T00:00:00.000Z')) {
  let now = at
  let seq = 0
  const timers = new Map<number, { at: number; run: () => void }>()
  return {
    now: () => now,
    after(ms: number, run: () => void) {
      const id = ++seq
      timers.set(id, { at: now + ms, run })
      return () => void timers.delete(id)
    },
    /** Moves it on, running what falls due in its order. */
    async pass(ms: number): Promise<void> {
      const end = now + ms
      await settled()
      for (;;) {
        const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0]
        if (!next) break
        timers.delete(next[0])
        now = Math.max(now, next[1].at)
        next[1].run()
        await settled()
      }
      now = end
    },
    /** Time goes by and no timer runs, as while a phone holds the app still. */
    sleep: (ms: number) => void (now += ms),
    waiting: () => timers.size
  }
}
export type FakeClock = ReturnType<typeof fakeClock>

export function fakeStore(did: string[] = []) {
  const kept = new Map<string, string>()
  const store = {
    kept,
    did,
    fails: false,
    /** Asked before each thing is done, as `set changes:rt_a`: what it gives is waited for, and what it throws is the answer. */
    before: null as null | ((what: string) => Promise<void> | void),
    get: async (key: string) => {
      if (store.before) await store.before(`get ${key}`)
      return kept.get(key) ?? null
    },
    set: async (key: string, value: string) => {
      if (store.before) await store.before(`set ${key}`)
      if (store.fails) throw new Error('the store is full')
      kept.set(key, value)
      did.push(`set ${key}`)
    },
    drop: async (key: string) => {
      if (store.before) await store.before(`drop ${key}`)
      kept.delete(key)
      did.push(`drop ${key}`)
    }
  }
  return store
}
export type FakeStore = ReturnType<typeof fakeStore>

type Frame = Record<string, unknown> & { t: string }

export interface FakeWire extends Wire {
  address: string
  sent: Frame[]
  closed: boolean
  /** It is gone and has not said so: what is sent on it throws. */
  dead: boolean
  /** From the computer: a frame, or a line as it is. */
  gives(f: unknown): void
  /** The connection goes. */
  drops(): void
  /** The frames sent of this kind. */
  of(t: string): Frame[]
}

export function fakeWire(address = 'a', did: string[] = []): FakeWire {
  let line: (l: string) => void = () => {}
  let end: () => void = () => {}
  const w: FakeWire = {
    address,
    sent: [],
    closed: false,
    dead: false,
    send: (l) => {
      if (w.dead) throw new Error('the socket is closed')
      if (w.closed) return
      const f = JSON.parse(l) as Frame
      w.sent.push(f)
      did.push(`send ${String(f.cmd ?? f.t)}`)
    },
    onLine: (cb) => void (line = cb),
    onEnd: (cb) => void (end = cb),
    close: () => void (w.closed = true),
    gives: (f) => {
      if (!w.closed) line(typeof f === 'string' ? f : JSON.stringify(f))
    },
    drops: () => {
      if (w.closed) return
      w.closed = true
      end()
    },
    of: (t) => w.sent.filter((f) => f.t === t)
  }
  return w
}

/** A whole platform. `reach` says what is at an address; without it every address answers. */
export function fakePlatform(o: { clock?: FakeClock; /** A phone that can keep the app at work off the screen, and whether it does. */ holds?: boolean; reach?: (address: string) => 'yes' | 'no' | 'other' | Promise<'yes' | 'no' | 'other'> } = {}) {
  const clock = o.clock ?? fakeClock()
  const did: string[] = []
  const store = fakeStore(did)
  const wires: FakeWire[] = []
  const keys = new Set<string>()
  const watching = new Set<(shown: boolean) => void>()
  const moving = new Set<() => void>()
  const broken: unknown[] = []
  const holding = new Set<() => void>()
  const ticking = new Set<() => void>()
  let shown = true
  let holds = o.holds === true
  let ids = 0
  const platform: Platform = {
    connect: async ({ address }) => {
      did.push(`connect ${address}`)
      const at = (await o.reach?.(address)) ?? 'yes'
      if (at === 'no') throw new Error('nobody answered')
      if (at === 'other') throw Object.assign(new Error('another key'), { code: 'OTHER_COMPUTER' })
      const w = fakeWire(address, did)
      wires.push(w)
      return w
    },
    keys: {
      make: async (id) => (keys.add(id), { publicKey: `KEY_${id}` }),
      sign: async (id, text) => {
        if (!keys.has(id)) throw new Error('no such key')
        return `signed_${text.split('\n').filter(Boolean).at(-1)}`
      },
      drop: async (id) => {
        if (store.before) await store.before(`drop key ${id}`)
        keys.delete(id)
        did.push(`drop key ${id}`)
      }
    },
    sha256: async () => new Uint8Array([0, 0, 0, 7]),
    store,
    newId: () => `id${++ids}`,
    now: clock.now,
    after: clock.after,
    shown: { is: () => shown, on: (cb) => (watching.add(cb), () => void watching.delete(cb)) },
    network: { on: (cb) => (moving.add(cb), () => void moving.delete(cb)) },
    ...(o.holds === undefined ? {} : { hold: { is: () => holds, on: (cb: () => void) => (holding.add(cb), () => void holding.delete(cb)), onTick: (cb: () => void) => (ticking.add(cb), () => void ticking.delete(cb)) } }),
    broke: (e) => void broken.push(e)
  }
  return {
    platform,
    clock,
    store,
    did,
    wires,
    keys,
    /** What the platform was told that a screen's callback threw. */
    broken,
    /** The phone is on another network. */
    move: () => {
      for (const cb of [...moving]) cb()
    },
    /** The newest connection. */
    wire: () => wires.at(-1)!,
    hold: (on: boolean) => {
      holds = on
      for (const cb of [...holding]) cb()
    },
    tick: () => {
      for (const cb of [...ticking]) cb()
    },
    show: (on: boolean) => {
      shown = on
      for (const cb of [...watching]) cb(on)
    }
  }
}
export type FakePlatform = ReturnType<typeof fakePlatform>
