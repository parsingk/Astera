// The Host's supervision of its Remote Gateway (remote runtime design §2.3): a fake spawn and a fake clock, as the MCP
// HTTP supervisor's tests have.
import { describe, it, expect } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createGatewaySupervisor, type GatewayChild, type GatewayState } from './gatewaySupervisor'
import type { RemoteSettings } from '../core/remote/settings'

class FakeChild extends EventEmitter implements GatewayChild {
  readonly pid = 77
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  killed = false
  exited = false
  constructor(readonly args: string[], readonly env: NodeJS.ProcessEnv) {
    super()
    this.stdin.on('finish', () => this.exit(0))
  }
  kill(): boolean {
    this.killed = true
    this.exit(null)
    return true
  }
  frame(m: unknown): void {
    this.stdout.write(`${JSON.stringify(m)}\n`)
  }
  exit(code: number | null): void {
    if (this.exited) return
    this.exited = true
    this.emit('exit', code, code === null ? 'SIGTERM' : null)
    this.emit('close', code, code === null ? 'SIGTERM' : null)
  }
}

const fakeClock = () => {
  let t = 0
  let timers: Array<{ due: number; fn: () => void; ms: number }> = []
  return {
    now: () => t,
    setTimer(fn: () => void, ms: number) {
      const timer = { due: t + ms, fn, ms }
      timers.push(timer)
      return () => {
        timers = timers.filter((x) => x !== timer)
      }
    },
    async advance(ms: number) {
      const end = t + ms
      for (;;) {
        const next = timers.filter((x) => x.due <= end).sort((a, b) => a.due - b.due)[0]
        if (!next) break
        timers = timers.filter((x) => x !== next)
        t = next.due
        next.fn()
        await settle()
      }
      t = end
    }
  }
}
const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
}

const CLI = { exec: '/app/astera', entry: '/app/out/main/cli.js', skills: '/app/skills' }
const on = (over: Partial<RemoteSettings> = {}): RemoteSettings => ({ enabled: true, listen: '100.64.0.5', port: 47831, ...over })

const rig = (o: { settings?: RemoteSettings } = {}) => {
  let settings = o.settings ?? on()
  const children: FakeChild[] = []
  const pushes: GatewayState[] = []
  const errLog: string[] = []
  const logs: string[] = []
  const attached: Array<{ linkGen: number; stdout: string[]; detached: boolean; events: { ready(f: never): void; failed(f: never): void; phones(f: never): void; hardCap(): void } }> = []
  const clock = fakeClock()
  const sup = createGatewaySupervisor({
    settings: async () => settings,
    cli: CLI,
    profileDir: '/p',
    env: { PATH: '/bin', ASTERA_HOST_CLI_EXEC: '/app/astera' },
    spawn: (_exec, args, opts) => {
      const c = new FakeChild(args, opts.env)
      children.push(c)
      return c
    },
    now: clock.now,
    setTimer: clock.setTimer,
    push: (s) => pushes.push(s),
    attach: (child, linkGen, events) => {
      const a = { linkGen, stdout: [] as string[], detached: false, events: events as never }
      child.stdout.on('data', (d: Buffer) => {
        a.stdout.push(d.toString())
        for (const line of d.toString().split('\n').filter(Boolean)) {
          const f = JSON.parse(line) as { t: string }
          if (f.t === 'gateway-ready') events.ready(f as never)
          if (f.t === 'gateway-failed') events.failed(f as never)
          if (f.t.startsWith('gateway-phones-')) events.phones(f as never)
        }
      })
      attached.push(a)
      return { closeConns: () => {}, detach: () => void (a.detached = true) }
    },
    errLog: { write: (m) => errLog.push(m) },
    log: (m) => logs.push(m)
  })
  return { sup, children, pushes, errLog, logs, attached, clock, set: (s: RemoteSettings) => (settings = s), last: () => children[children.length - 1] }
}

describe('the Gateway supervisor (remote runtime design §2.3)', () => {
  it('is disabled and spawns nothing while Remote is off', async () => {
    const r = rig({ settings: on({ enabled: false }) })
    await r.sup.reload()
    expect(r.sup.status()).toMatchObject({ state: 'disabled' })
    expect(r.children).toHaveLength(0)
  })
  // Remote status design §7.10: a Host that starts on a shut-down Runtime (its own app opened later, an MCP server,
  // `astera host start`) comes up with its Gateway closed, as with Remote off
  it('is disabled and spawns nothing while the Runtime is shut down', async () => {
    const r = rig({ settings: on({ shutDown: true }) })
    await r.sup.reload()
    expect(r.sup.status()).toMatchObject({ state: 'disabled' })
    expect(r.children).toHaveLength(0)
  })
  // Mobile M1 design §5: two audiences, each with its switch, its address and its own word on how it stands
  describe('for phones', () => {
    const LAN = '192.168.0.10'
    const ready = { t: 'gateway-ready', port: 47831, fingerprint: 'fp' }
    it('runs for phones alone, and Remote stays off to whoever asks about computers', async () => {
      const r = rig({ settings: on({ enabled: false, phones: true, phonesListen: [LAN] }) })
      await r.sup.reload()
      expect(r.last().args.slice(3)).toEqual(['--listen', '127.0.0.1', '--port', '47831', '--phones', LAN])
      expect(r.sup.phonesStatus()).toEqual({ state: 'starting', listen: LAN, port: 47831 })
      r.last().frame({ ...ready, address: '127.0.0.1' })
      r.last().frame({ ...ready, t: 'gateway-phones-ready', address: LAN })
      await settle()
      expect(r.sup.phonesStatus()).toEqual({ state: 'ready', listen: LAN, port: 47831, fingerprint: 'fp' })
      expect(r.sup.status()).toEqual({ state: 'disabled' })
      expect(r.pushes).toEqual([])
    })
    it('says apart how the computers’ address and the phones’ stand', async () => {
      const r = rig({ settings: on({ phones: true, phonesListen: [LAN] }) })
      await r.sup.reload()
      r.last().frame({ ...ready, address: '100.64.0.5' })
      r.last().frame({ t: 'gateway-phones-failed', address: LAN, code: 'BIND_ADDRESS', message: 'not here' })
      await settle()
      expect(r.sup.status()).toEqual({ state: 'ready', listen: '100.64.0.5', port: 47831, fingerprint: 'fp' })
      expect(r.sup.phonesStatus()).toEqual({ state: 'failed', code: 'BIND_ADDRESS', message: 'not here', listen: LAN, port: 47831 })
    })
    it('a Gateway that goes on without the computers’ address has failed for them, and is left running', async () => {
      const r = rig({ settings: on({ phones: true, phonesListen: [LAN] }) })
      await r.sup.reload()
      r.last().frame({ t: 'gateway-failed', code: 'BIND_ADDRESS', message: 'not here' })
      r.last().frame({ ...ready, t: 'gateway-phones-ready', address: LAN })
      await settle()
      expect(r.sup.status()).toMatchObject({ state: 'failed', code: 'BIND_ADDRESS', listen: '100.64.0.5' })
      expect(r.sup.phonesStatus()).toMatchObject({ state: 'ready', listen: LAN })
      await r.clock.advance(60_000)
      await r.sup.reload()
      expect(r.children).toHaveLength(1)
      r.last().frame({ ...ready, address: '100.64.0.5' })
      await settle()
      expect(r.sup.status()).toMatchObject({ state: 'ready', listen: '100.64.0.5' })
      expect(r.sup.phonesStatus()).toMatchObject({ state: 'ready', fingerprint: 'fp' })
    })
    it('at an address both use, either switch is turned with the Gateway left running', async () => {
      const both = { listen: LAN, phonesListen: [LAN] }
      const r = rig({ settings: on(both) })
      await r.sup.reload()
      r.last().frame({ ...ready, address: LAN })
      await settle()
      expect(r.sup.phonesStatus()).toEqual({ state: 'disabled' })
      r.set(on({ ...both, phones: true }))
      await r.sup.reload()
      expect(r.sup.phonesStatus()).toEqual({ state: 'ready', listen: LAN, port: 47831, fingerprint: 'fp' })
      expect(r.children).toHaveLength(1)
      expect(r.last().args).not.toContain('--phones')
    })
    it('turning phones off gives the computers’ address back nothing it had lost, and ends a Gateway nobody uses', async () => {
      const r = rig({ settings: on({ phones: true, phonesListen: [LAN] }) })
      await r.sup.reload()
      r.set(on({ phonesListen: [LAN] }))
      await r.sup.reload()
      expect(r.last().args.slice(3)).toEqual(['--listen', '100.64.0.5', '--port', '47831'])
      r.set(on({ enabled: false, phonesListen: [LAN] }))
      await r.sup.reload()
      expect(r.last().exited).toBe(true)
      expect([r.sup.status(), r.sup.phonesStatus()]).toEqual([{ state: 'disabled' }, { state: 'disabled' }])
    })
    it('one that ran without an address and then ended is started again as any that crashed', async () => {
      const r = rig({ settings: on({ phones: true, phonesListen: [LAN] }) })
      await r.sup.reload()
      r.last().frame({ t: 'gateway-failed', code: 'BIND_ADDRESS', message: 'not here' })
      r.last().frame({ ...ready, t: 'gateway-phones-ready', address: LAN })
      await settle()
      await r.clock.advance(10 * 60_000)
      r.last().exit(1)
      await settle()
      expect(r.sup.phonesStatus()).toMatchObject({ state: 'failed', code: 'GATEWAY_EXITED' })
      await r.clock.advance(1_000)
      expect(r.children).toHaveLength(2)
    })
    it('is not taken for failing by what its phones’ address was before', async () => {
      const r = rig({ settings: on({ phones: true, phonesListen: [LAN] }) })
      await r.sup.reload()
      r.last().frame({ ...ready, address: '100.64.0.5' })
      r.last().frame({ t: 'gateway-phones-failed', address: LAN, code: 'BIND_ADDRESS', message: 'not here' })
      await settle()
      r.set(on())
      await r.sup.reload({ now: true })
      r.last().frame({ ...ready, address: '100.64.0.5' })
      await settle()
      await r.sup.reload({ now: true })
      expect(r.children).toHaveLength(2)
    })
    describe('at more than one address', () => {
      const VPN = '100.70.1.2'
      const two = (over: Partial<RemoteSettings> = {}): RemoteSettings => on({ enabled: false, phones: true, phonesListen: [LAN, VPN], ...over })
      const listens = (address: string) => ({ ...ready, t: 'gateway-phones-ready', address })
      const fails = (address: string, code = 'BIND_ADDRESS') => ({ t: 'gateway-phones-failed', address, code, message: 'not here' })
      it('is ready once each has answered, and says at which a phone can connect', async () => {
        const r = rig({ settings: two() })
        await r.sup.reload()
        expect(r.last().args.slice(-2)).toEqual(['--phones', `${LAN},${VPN}`])
        r.last().frame(listens(LAN))
        await settle()
        // One of them says nothing yet: a code made now would leave it out
        expect(r.sup.phonesStatus()).toMatchObject({ state: 'starting' })
        r.last().frame(listens(VPN))
        await settle()
        expect(r.sup.phonesStatus()).toEqual({ state: 'ready', listen: LAN, port: 47831, fingerprint: 'fp' })
        expect(r.sup.phonesAt()).toEqual([LAN, VPN])
      })
      it('is ready with one that could not be listened at, which is not among those a phone connects at', async () => {
        const r = rig({ settings: two() })
        await r.sup.reload()
        r.last().frame(fails(LAN))
        r.last().frame(listens(VPN))
        await settle()
        expect(r.sup.phonesStatus()).toEqual({ state: 'ready', listen: VPN, port: 47831, fingerprint: 'fp' })
        expect(r.sup.phonesAt()).toEqual([VPN])
        // The laptop is home again
        r.last().frame(listens(LAN))
        await settle()
        expect(r.sup.phonesAt()).toEqual([LAN, VPN])
      })
      it('has failed when it listens at none', async () => {
        const r = rig({ settings: two() })
        await r.sup.reload()
        r.last().frame(fails(LAN))
        r.last().frame(fails(VPN, 'BIND_IN_USE'))
        await settle()
        expect(r.sup.phonesStatus()).toMatchObject({ state: 'failed', code: 'BIND_ADDRESS', listen: LAN })
        expect(r.sup.phonesAt()).toEqual([])
      })
      it('counts the computers’ address where phones use that too', async () => {
        const r = rig({ settings: two({ enabled: true, listen: LAN }) })
        await r.sup.reload()
        expect(r.last().args.slice(3)).toEqual(['--listen', LAN, '--port', '47831', '--phones', VPN])
        r.last().frame({ ...ready, address: LAN })
        r.last().frame(fails(VPN))
        await settle()
        expect(r.sup.phonesStatus()).toMatchObject({ state: 'ready', listen: LAN })
        expect(r.sup.phonesAt()).toEqual([LAN])
      })
      it('starts anew when one is added, and has none once phones are off', async () => {
        const r = rig({ settings: two({ phonesListen: [LAN] }) })
        await r.sup.reload()
        r.last().frame(listens(LAN))
        await settle()
        r.set(two())
        await r.sup.reload()
        expect(r.children).toHaveLength(2)
        r.set(two({ enabled: true, phones: false }))
        await r.sup.reload()
        expect(r.sup.phonesAt()).toEqual([])
      })
    })
    it('a Gateway that ended has failed for both', async () => {
      const r = rig({ settings: on({ phones: true, phonesListen: [LAN] }) })
      await r.sup.reload()
      r.last().exit(1)
      await settle()
      expect([r.sup.status().state, r.sup.phonesStatus().state]).toEqual(['failed', 'failed'])
    })
  })
  it('starts the Gateway on the reload after the mark is cleared', async () => {
    const r = rig({ settings: on({ shutDown: true }) })
    await r.sup.reload()
    expect(r.children).toHaveLength(0)
    r.set(on())
    await r.sup.reload()
    expect(r.children).toHaveLength(1)
    expect(r.sup.status()).toMatchObject({ state: 'starting' })
  })
  it('a running Gateway is stopped by the reload that finds the mark', async () => {
    const r = rig()
    await r.sup.reload()
    r.last().frame({ t: 'gateway-ready', port: 47831, address: '100.64.0.5', fingerprint: 'fp' })
    await settle()
    r.set(on({ shutDown: true }))
    const reloaded = r.sup.reload()
    await settle()
    r.last().exit(0)
    await reloaded
    expect(r.sup.status()).toMatchObject({ state: 'disabled' })
    expect(r.children).toHaveLength(1)
  })
  it('spawns `runtime gateway` with the listen settings, and is ready on its frame', async () => {
    const r = rig()
    await r.sup.reload()
    expect(r.last().args).toEqual([CLI.entry, 'runtime', 'gateway', '--listen', '100.64.0.5', '--port', '47831'])
    expect(r.last().env).toMatchObject({ ELECTRON_RUN_AS_NODE: '1', ASTERA_PROFILE_DIR: '/p' })
    expect(r.sup.status()).toMatchObject({ state: 'starting' })
    r.last().frame({ t: 'gateway-ready', port: 47831, address: '100.64.0.5', fingerprint: 'fp' })
    await settle()
    expect(r.sup.status()).toEqual({ state: 'ready', listen: '100.64.0.5', port: 47831, fingerprint: 'fp' })
  })
  it('a bind failure is failed with its code and tried again on the 30 s cadence', async () => {
    const r = rig()
    await r.sup.reload()
    r.last().frame({ t: 'gateway-failed', code: 'BIND_IN_USE', message: 'in use' })
    await settle()
    r.last().exit(1)
    await settle()
    expect(r.sup.status()).toMatchObject({ state: 'failed', code: 'BIND_IN_USE' })
    await r.clock.advance(29_000)
    expect(r.children).toHaveLength(1)
    await r.clock.advance(1_000)
    expect(r.children).toHaveLength(2)
  })
  // Performance audit H8: a port another program keeps does not free itself; each named failure in a row waits longer,
  // up to ten minutes, so a Runtime left in that state does not start a Gateway process every 30 s for days.
  it('a named failure that keeps happening waits longer each time, up to ten minutes', async () => {
    const r = rig()
    await r.sup.reload()
    const failOnce = async (): Promise<void> => {
      r.last().frame({ t: 'gateway-failed', code: 'BIND_IN_USE', message: 'in use' })
      await settle()
      r.last().exit(1)
      await settle()
    }
    const waits: number[] = []
    for (let i = 0; i < 7; i++) {
      await failOnce()
      const before = r.children.length
      let waited = 0
      while (r.children.length === before && waited < 20 * 60_000) {
        await r.clock.advance(1_000)
        waited += 1_000
      }
      waits.push(waited)
    }
    expect(waits[0]).toBe(30_000)
    for (let i = 1; i < waits.length; i++) expect(waits[i]).toBeGreaterThanOrEqual(waits[i - 1])
    expect(Math.max(...waits)).toBe(10 * 60_000)
  })
  // Second pass H2-1: an exit the Gateway does not name settled at a flat 30 s for good, so a Gateway that crashed at
  // every start was started again every 30 s for the Host's whole life.
  it('an unnamed exit that keeps happening waits longer each time past the short tries, up to ten minutes', async () => {
    const r = rig()
    await r.sup.reload()
    const waits: number[] = []
    for (let i = 0; i < 10; i++) {
      r.last().exit(1)
      await settle()
      const before = r.children.length
      let waited = 0
      while (r.children.length === before && waited < 20 * 60_000) {
        await r.clock.advance(1_000)
        waited += 1_000
      }
      waits.push(waited)
    }
    expect(waits.slice(0, 4)).toEqual([1_000, 2_000, 5_000, 30_000])
    for (let i = 1; i < waits.length; i++) expect(waits[i]).toBeGreaterThanOrEqual(waits[i - 1])
    expect(Math.max(...waits)).toBe(10 * 60_000)
  })
  // Final review M5: the person changing the port starts the count again; their new setting is not made to wait the
  // ten minutes the old one earned.
  it('a changed setting starts the named-failure waits again', async () => {
    const r = rig()
    await r.sup.reload()
    const failOnce = async (): Promise<void> => {
      r.last().frame({ t: 'gateway-failed', code: 'BIND_IN_USE', message: 'in use' })
      await settle()
      r.last().exit(1)
      await settle()
    }
    for (let i = 0; i < 5; i++) {
      await failOnce()
      const before = r.children.length
      while (r.children.length === before) await r.clock.advance(60_000)
    }
    r.set(on({ port: 47900 }))
    await r.sup.reload()
    await failOnce()
    const before = r.children.length
    let waited = 0
    while (r.children.length === before && waited < 20 * 60_000) {
      await r.clock.advance(1_000)
      waited += 1_000
    }
    expect(waited).toBe(30_000)
  })
  // Phase 3 minor: an app greeting reloads too, and must not cut a failed Gateway's cadence short; the person's own
  // `runtime start` (runtime-reload) does try again at once.
  it('a plain reload leaves a failed Gateway to its cadence; reload({ now: true }) tries again at once', async () => {
    const r = rig()
    await r.sup.reload()
    r.last().frame({ t: 'gateway-failed', code: 'BIND_IN_USE', message: 'in use' })
    await settle()
    r.last().exit(1)
    await settle()
    await r.sup.reload()
    expect(r.children).toHaveLength(1)
    await r.sup.reload({ now: true })
    expect(r.children).toHaveLength(2)
  })
  it('restarts a crashed Gateway after 1, 2 then 5 seconds, each with a new link generation', async () => {
    const r = rig()
    await r.sup.reload()
    for (const wait of [1_000, 2_000, 5_000]) {
      r.last().exit(1)
      await settle()
      expect(r.sup.status()).toMatchObject({ state: 'failed' })
      await r.clock.advance(wait - 1)
      const before = r.children.length
      await r.clock.advance(1)
      expect(r.children.length).toBe(before + 1)
    }
    expect(r.attached.map((a) => a.linkGen)).toEqual([1, 2, 3, 4])
    expect(r.attached.slice(0, 3).every((a) => a.detached)).toBe(true)
  })
  it('writes stderr to the gateway log redacted, and never logs stdout (Review Focus 4)', async () => {
    const r = rig()
    await r.sup.reload()
    r.last().stderr.write('bad frame {"t":"auth","token":"SECRET-TOKEN-VALUE"}\n')
    r.last().frame({ t: 'gateway-ready', port: 1, address: 'a', fingerprint: 'f' })
    await settle()
    const all = [...r.errLog, ...r.logs].join('\n')
    expect(all).not.toContain('SECRET-TOKEN-VALUE')
    expect(r.errLog.some((l) => l.includes('[redacted]'))).toBe(true)
    expect(all).not.toContain('gateway-ready')
  })
  // Phase 3 minor: a stderr that never ends a line cannot grow without bound; it is written in pieces.
  it('writes a stderr line with no end in pieces of at most 64 KiB', async () => {
    const r = rig()
    await r.sup.reload()
    r.last().stderr.write('x'.repeat(200 * 1024))
    await settle()
    expect(r.errLog.length).toBeGreaterThanOrEqual(3)
    for (const m of r.errLog) expect(m.length).toBeLessThanOrEqual(64 * 1024 + 64)
  })
  it('does not restart for a reload with the same settings, and restarts for new ones', async () => {
    const r = rig()
    await r.sup.reload()
    await r.sup.reload()
    expect(r.children).toHaveLength(1)
    r.set(on({ port: 50000 }))
    await r.sup.reload()
    expect(r.children).toHaveLength(2)
    expect(r.children[0].exited).toBe(true)
  })
  it('stops by ending stdin, and kill() restarts it now (the hard cap, DC-2)', async () => {
    const r = rig()
    await r.sup.reload()
    r.sup.kill()
    await settle()
    expect(r.children[0].killed).toBe(true)
    await r.clock.advance(1_000)
    expect(r.children).toHaveLength(2)
    await r.sup.stop()
    expect(r.children[1].exited).toBe(true)
    expect(r.children[1].killed).toBe(false)
    expect(r.sup.status()).toMatchObject({ state: 'disabled' })
  })
  it('says why when this Host has no CLI paths', async () => {
    const r = rig()
    const sup = createGatewaySupervisor({ settings: async () => on(), cli: null, profileDir: '/p', env: {}, push: () => {}, attach: () => ({ closeConns: () => {}, detach: () => {} }), log: () => {} })
    await sup.reload()
    expect(sup.status()).toMatchObject({ state: 'failed', code: 'NO_CLI_PATHS' })
    expect(r.children).toHaveLength(0)
  })
})
