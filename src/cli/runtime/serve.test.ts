import { describe, it, expect } from 'vitest'
import { SERVE_POLL_MS, SERVE_SHUT_POLL_MS, runServe, type ServeDeps } from './serve'
import type { RemoteSettings } from '../../core/remote/settings'

/**
 * A fake machine for `serve`: each step of the loop sleeps through `sleep`, which records the wait and, after
 * `stopAfter` sleeps, delivers SIGTERM. A Host child exits with the codes the test lines up.
 */
const rig = (o: {
  enabled?: boolean
  phones?: boolean
  /** Whether each read of the settings finds the shut-down mark; the last one repeats. */
  shut?: boolean[]
  /** How many of the first reads fail. */
  unreadable?: number
  hostAnswers?: boolean[]
  exits?: Array<number | null>
  hold?: boolean
  holds?: boolean[]
  unusable?: string
  /** Each look for a version installed over this one; the last one repeats. */
  elsewhere?: boolean[]
  stopAfter?: number
}) => {
  const waits: number[] = []
  const events: string[] = []
  const answers = [...(o.hostAnswers ?? [])]
  const exits = [...(o.exits ?? [])]
  let onSignal: (() => void) | null = null
  let children = 0
  const shut = [...(o.shut ?? [])]
  const elsewhere = [...(o.elsewhere ?? [])]
  let unreadable = o.unreadable ?? 0
  const deps: ServeDeps = {
    settings: async (): Promise<RemoteSettings> => {
      if (unreadable-- > 0) throw new Error('remote-runtime.json is not JSON')
      const marked = shut.length > 1 ? shut.shift()! : (shut[0] ?? false)
      return { enabled: o.enabled ?? true, listen: '127.0.0.1', port: 47831, ...(o.phones ? { phones: true } : {}), ...(marked ? { shutDown: true } : {}) }
    },
    hold: () => (o.holds && o.holds.length > 0 ? o.holds.shift()! : (o.hold ?? false)),
    hostAnswers: async () => answers.shift() ?? false,
    installedElsewhere: () => (elsewhere.length > 1 ? elsewhere.shift()! : (elsewhere[0] ?? false)),
    startHostChild: () => {
      if (o.unusable) return { unusable: o.unusable }
      children++
      events.push('start')
      const code = exits.length > 0 ? exits.shift()! : 'never'
      let kill!: () => void
      const wait = new Promise<number | null>((resolve) => {
        kill = () => resolve(null)
        if (code !== 'never') setImmediate(() => resolve(code as number | null))
      })
      return {
        wait,
        kill: (signal) => {
          events.push(`kill:${signal}`)
          kill()
        }
      }
    },
    sleep: async (ms) => {
      waits.push(ms)
      if (waits.length >= (o.stopAfter ?? 5)) onSignal?.()
      await new Promise((r) => setImmediate(r))
    },
    onSignal: (fn) => {
      onSignal = fn
    },
    now: () => 0,
    log: (m) => events.push(`log:${m}`)
  }
  return { deps, waits, events, children: () => children, signal: () => onSignal?.() }
}

describe('astera runtime serve (remote runtime design §2.9, X1-13)', () => {
  it('starts no Host while Remote is off, and looks again every 10 s', async () => {
    const r = rig({ enabled: false, stopAfter: 3 })
    expect(await runServe(r.deps)).toBe(0)
    expect(r.children()).toBe(0)
    expect(r.waits).toEqual([10_000, 10_000, 10_000])
  })
  // Mobile M1 design §5: a phone finds nobody at home without a Host
  it('keeps a Host running for phones alone', async () => {
    const r = rig({ enabled: false, phones: true, stopAfter: 1, exits: [1] })
    await runServe(r.deps)
    expect(r.children()).toBe(1)
  })
  // Remote status design §7.10: a person shut this Runtime down from another computer. The service keeps running and
  // starts nothing, looking every 2 s so that `astera runtime start` is picked up soon
  it('starts no Host while the Runtime is shut down, and looks again every 2 s', async () => {
    const r = rig({ shut: [true], stopAfter: 4 })
    expect(await runServe(r.deps)).toBe(0)
    expect(r.children()).toBe(0)
    expect(SERVE_SHUT_POLL_MS).toBe(2_000)
    expect(r.waits).toEqual([SERVE_SHUT_POLL_MS, SERVE_SHUT_POLL_MS, SERVE_SHUT_POLL_MS, SERVE_SHUT_POLL_MS])
  })
  it('starts a Host on the first look after the mark is cleared', async () => {
    // The Host it starts leaves with 0, so the loop sleeps a third time and the rig ends it there
    const r = rig({ shut: [true, true, false], exits: [0], stopAfter: 3 })
    await runServe(r.deps)
    expect(r.waits).toEqual([SERVE_SHUT_POLL_MS, SERVE_SHUT_POLL_MS, SERVE_POLL_MS])
    expect(r.children()).toBe(1)
  })
  it('a Host somebody else started on a shut-down Runtime is not watched at the slow pace', async () => {
    const r = rig({ shut: [true], hostAnswers: [true, true], stopAfter: 2 })
    await runServe(r.deps)
    expect(r.children()).toBe(0)
    expect(r.waits).toEqual([SERVE_SHUT_POLL_MS, SERVE_SHUT_POLL_MS])
  })
  // Final review M8: turning a Runtime off retires its Host, which leaves with 0. That is not another Host holding
  // the address, and the wait is the mark's own two seconds, not the ten of a Host to watch
  it('a Host that left because the Runtime was turned off is logged as that, and waited for at the mark\u2019s pace', async () => {
    const r = rig({ shut: [false, true], exits: [0], stopAfter: 2 })
    expect(await runServe(r.deps)).toBe(0)
    expect(r.children()).toBe(1)
    expect(r.waits).toEqual([SERVE_SHUT_POLL_MS, SERVE_SHUT_POLL_MS])
    const logs = r.events.filter((e) => e.startsWith('log:'))
    expect(logs).toEqual(['log:the Host left with 0 (the Runtime was turned off); starting none until `astera runtime start`'])
  })
  it('a Host that left with 0 for any other reason is still another Host\u2019s to watch, in 10 s', async () => {
    const r = rig({ exits: [0], stopAfter: 1 })
    expect(await runServe(r.deps)).toBe(0)
    expect(r.waits).toEqual([SERVE_POLL_MS])
    expect(r.events.filter((e) => e.startsWith('log:'))).toEqual(['log:the Host left with 0 (another Host holds this profile address); looking again in 10 s'])
  })

  it('shut down with Remote off looks every 2 s as well: a start sets both', async () => {
    const r = rig({ enabled: false, shut: [true], stopAfter: 2 })
    await runServe(r.deps)
    expect(r.children()).toBe(0)
    expect(r.waits).toEqual([SERVE_SHUT_POLL_MS, SERVE_SHUT_POLL_MS])
  })
  it('an update hold still comes first on a shut-down Runtime', async () => {
    const r = rig({ shut: [true], hold: true, stopAfter: 2 })
    await runServe(r.deps)
    expect(r.waits).toEqual([SERVE_POLL_MS, SERVE_POLL_MS])
  })
  // Review focus 4: the settings file is somebody's hand edit. Nothing is started on a guess
  it('an unreadable file starts no Host', async () => {
    const r = rig({ unreadable: 2, stopAfter: 2 })
    await runServe(r.deps)
    expect(r.children()).toBe(0)
    expect(r.waits).toEqual([SERVE_POLL_MS, SERVE_POLL_MS])
    expect(r.events.filter((e) => e.startsWith('log:remote-runtime.json could not be read'))).toHaveLength(2)
  })
  it('watches a Host someone else started instead of starting a second', async () => {
    const r = rig({ hostAnswers: [true, true], stopAfter: 2 })
    await runServe(r.deps)
    expect(r.children()).toBe(0)
    expect(r.waits).toEqual([10_000, 10_000])
  })
  it('restarts a crashing Host child after 1, 2, 5 then 30 seconds', async () => {
    const r = rig({ exits: [3, 3, 3, 3], stopAfter: 4 })
    await runServe(r.deps)
    expect(r.children()).toBe(4)
    expect(r.waits).toEqual([1_000, 2_000, 5_000, 30_000])
  })
  it('a Host child that left with 0 is followed by a 10 s wait, so a Host it cannot see is not raced in a loop (review I3)', async () => {
    // Something answers the Host's address but not this CLI's handshake: every child leaves with 0 at once.
    const r = rig({ exits: [0, 0, 0], hostAnswers: [false, false, false], stopAfter: 2 })
    await runServe(r.deps)
    expect(r.children()).toBe(2)
    expect(r.waits).toEqual([10_000, 10_000])
  })
  it('starts no Host while an update hold is valid', async () => {
    const r = rig({ hold: true, stopAfter: 2 })
    await runServe(r.deps)
    expect(r.children()).toBe(0)
  })
  it('forwards SIGTERM to its Host child and exits 0 (it has no way to write the setting at all)', async () => {
    const r = rig({ stopAfter: 99 })
    const done = runServe(r.deps)
    await new Promise((x) => setImmediate(x))
    await new Promise((x) => setImmediate(x))
    expect(r.children()).toBe(1)
    r.signal()
    expect(await done).toBe(0)
    expect(r.events).toContain('kill:SIGTERM')
  })

  // Phase 11 review I4: what the docs and the OS recipes count on. An update that begins while serve runs ends it with
  // 75, its Host told to stop first, so nothing of the old version holds the install folder and the supervisor starts
  // the new one; a configuration it cannot use ends it with 78 instead of a restart loop.
  it('a hold that appears while it runs ends it with 75 once its Host has left', async () => {
    // The update path retires the Host (it leaves with 0); the next look sees the hold the app wrote.
    const r = rig({ holds: [false, true], hostAnswers: [false], exits: [0], stopAfter: 50 })
    expect(await runServe(r.deps)).toBe(75)
    expect(r.children()).toBe(1)
    expect(r.events.some((e) => e.includes('update'))).toBe(true)
  })
  it('a serve started under a hold waits for it, and is not ended by it', async () => {
    const r = rig({ holds: [true, true, false], hostAnswers: [false, false, false], exits: [null], stopAfter: 3 })
    expect(await runServe(r.deps)).toBe(0)
    expect(r.waits.slice(0, 2)).toEqual([10_000, 10_000])
  })
  it('a configuration it cannot use ends it with 78, and starts nothing', async () => {
    const r = rig({ unusable: 'the CLI paths are missing: open the Astera app once' })
    expect(await runServe(r.deps)).toBe(78)
    expect(r.children()).toBe(0)
    expect(r.events.some((e) => e.includes('CLI paths are missing'))).toBe(true)
  })

  describe('a new version (remote update design §5.5, §5.6)', () => {
    const steps = (r: ReturnType<typeof rig>): string[] => r.events.filter((e) => !e.startsWith('log:'))

    it('a Host that left for it ends serve with 75 at once, so its supervisor starts the new one', async () => {
      const r = rig({ exits: [75] })
      expect(await runServe(r.deps)).toBe(75)
      expect(steps(r)).toEqual(['start'])
      expect(r.waits).toEqual([])
    })

    it('a Host that refused the records of a newer version ends serve with 78, and says what helps', async () => {
      const r = rig({ exits: [5] })
      expect(await runServe(r.deps)).toBe(78)
      expect(steps(r)).toEqual(['start'])
      expect(r.events.at(-1)).toMatch(/newer version.*astera runtime restore/)
    })

    it('found installed over this one it leaves with 75 before it starts a Host', async () => {
      const r = rig({ elsewhere: [true] })
      expect(await runServe(r.deps)).toBe(75)
      expect(steps(r)).toEqual([])
    })

    it('a Host that crashed after it was installed is followed by the new version', async () => {
      const r = rig({ exits: [70], elsewhere: [false, true] })
      expect(await runServe(r.deps)).toBe(75)
      expect(steps(r)).toEqual(['start'])
    })

    it('never while a Host answers: a new version waits until someone asks for it', async () => {
      const r = rig({ elsewhere: [true], hostAnswers: [true, true, true], stopAfter: 3 })
      expect(await runServe(r.deps)).toBe(0)
      expect(r.waits).toEqual([10_000, 10_000, 10_000])
    })

    it('never while Remote is off: nothing is started either way', async () => {
      const r = rig({ enabled: false, elsewhere: [true], stopAfter: 2 })
      expect(await runServe(r.deps)).toBe(0)
    })
  })
})
