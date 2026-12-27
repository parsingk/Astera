// The registry of a remote preview's forwards (remote preview design §7.3, §7.4): who may open one, one ssh per port
// shared by the tabs on it, and restarts that never crowd the server's sshd.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RemoteError } from '../../core/remote/client'
import type { SshTarget } from '../../core/remote/link'
import type { SshPortForward } from '../../core/remote/sshTransport'
import type { PreviewForwardMessage } from '../../core/types'
import {
  createPreviewForwards,
  LINK_POLL_MS,
  READY_CAP_MS,
  RESTART_AFTER_LINK_MS,
  RESTART_FIRST_MS,
  RESTART_GAP_MS,
  RESTART_MAX,
  RESTART_STEPS_MS,
  STEADY_MS,
  type PreviewGate
} from './previewForwards'

interface FakeForward extends SshPortForward {
  closed: boolean
  say(line: string): void
  end(e: RemoteError | null): void
}

function fakeForward(): FakeForward {
  let line: ((l: string) => void) | null = null
  let resolve: (e: RemoteError | null) => void = () => {}
  const ended = new Promise<RemoteError | null>((r) => (resolve = r))
  const f: FakeForward = {
    closed: false,
    ended,
    onLine: (cb) => void (line = cb),
    close: () => {
      f.closed = true
      resolve(null)
    },
    say: (l) => line?.(l),
    end: (e) => resolve(e)
  }
  return f
}

const sshErr = (reason: string): RemoteError => new RemoteError(reason === 'ssh-auth' ? 'RUNTIME_AUTH_FAILED' : 'RUNTIME_OFFLINE', reason, { reason })
const SSH: SshTarget = { destination: 'build-box', knownHostsFile: '/p/runtimes/ssh_known_hosts' }
const GATEWAY = { port: 47831, pin: 'pin' }
const OK: PreviewGate = { ok: true, name: 'build-box', ssh: SSH, gateway: GATEWAY, offline: false }

function harness(o: { ready?: boolean; probeMs?: number; gateMs?: number } = {}) {
  let ready = o.ready ?? true
  const probeMs = o.probeMs ?? 0
  const gateMs = o.gateMs ?? 0
  const starts: Array<{ t: SshTarget; f: { local: number; ipv6: boolean; target: string; port: number }; fwd: FakeForward; at: number }> = []
  const emitted: PreviewForwardMessage[] = []
  const gates: Record<string, PreviewGate> = {}
  const gateAsks: string[] = []
  const busy = new Set<number>()
  const listening = new Set<number>()
  const here = new Set<PreviewGate>()
  let free = 40000
  /** What the system hands out as free next, when a test says: it may name the same number twice. */
  const frees: number[] = []
  let startFails: RemoteError | null = null
  let freeFails: Error | null = null
  const reg = createPreviewForwards({
    gate: async (id) => {
      gateAsks.push(id)
      if (gateMs > 0) await new Promise((r) => setTimeout(r, gateMs))
      return gates[id] ?? OK
    },
    start: async (t, f) => {
      if (startFails) throw startFails
      const fwd = fakeForward()
      starts.push({ t, f, fwd, at: Date.now() })
      if (ready) listening.add(f.local)
      return fwd
    },
    probe: async (p) => {
      if (probeMs > 0) await new Promise((r) => setTimeout(r, probeMs))
      return !busy.has(p)
    },
    anyFree: async () => {
      if (freeFails) throw freeFails
      return frees.shift() ?? ++free
    },
    ipv6: async () => true,
    seenHere: async (g) => (expect(g).toEqual(GATEWAY), here.size > 0),
    listening: async (p) => listening.has(p),
    emit: (m) => emitted.push(m),
    now: () => Date.now()
  })
  const open = (user: string, port = 5173, runtimeId = 'rt_1', target = 'localhost') => reg.open({ runtimeId, target, port, user })
  const states = (): string[] => emitted.map((m) => (m.state.kind === 'up' ? (m.state.blocked ? 'blocked' : 'up') : m.state.kind === 'failed' ? `failed:${m.state.reason}` : m.state.kind))
  return {
    reg,
    starts,
    emitted,
    gates,
    gateAsks,
    busy,
    frees,
    here,
    listening,
    open,
    states,
    failStart: (e: RemoteError | null) => void (startFails = e),
    /** The system has no free port to hand out, or has one again. */
    failFree: (e: Error | null) => void (freeFails = e),
    /** Whether an ssh started from now on is seen listening. */
    setReady: (v: boolean) => void (ready = v),
    last: () => emitted[emitted.length - 1]
  }
}

const advance = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
/** Opens and lets the forward come up. */
async function up(h: ReturnType<typeof harness>, user = 'tab-1', port = 5173, runtimeId = 'rt_1') {
  const a = await h.open(user, port, runtimeId)
  await advance(200)
  if (!a.ok) throw new Error(a.code)
  return a
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
})
afterEach(() => vi.useRealTimers())

describe('who may open a forward (§7.3)', () => {
  it('refuses a Runtime that is gone, not reached over SSH, or paired read-only, and starts nothing', async () => {
    const h = harness()
    h.gates.gone = { ok: false, code: 'RUNTIME_NOT_FOUND', message: 'no such Runtime' }
    h.gates.lan = { ok: false, code: 'RUNTIME_SSH_ONLY', message: 'not over SSH' }
    h.gates.ro = { ok: false, code: 'RUNTIME_READ_ONLY', message: 'read-only' }
    expect(await h.open('t', 5173, 'gone')).toEqual({ ok: false, code: 'RUNTIME_NOT_FOUND', message: 'no such Runtime' })
    expect(await h.open('t', 5173, 'lan')).toMatchObject({ ok: false, code: 'RUNTIME_SSH_ONLY' })
    expect(await h.open('t', 5173, 'ro')).toMatchObject({ ok: false, code: 'RUNTIME_READ_ONLY' })
    expect(h.starts).toEqual([])
    expect(h.reg.size()).toBe(0)
  })
  it('forwards to the remote’s loopback only, and to a port a listener can have', async () => {
    const h = harness()
    for (const target of ['example.com', '10.0.0.5', '127.0.0.1.evil.com', '', '::1', '127.0.0.256', 'LOCALHOST '])
      expect(await h.open('t', 5173, 'rt_1', target), target).toMatchObject({ ok: false, code: 'BAD_TARGET' })
    for (const port of [0, -1, 65536, 1.5, Number.NaN]) expect(await h.open('t', port), String(port)).toMatchObject({ ok: false, code: 'BAD_TARGET' })
    expect(h.gateAsks).toEqual([])
    expect(h.starts).toEqual([])
    expect(await h.open('t', 8000, 'rt_1', '127.0.0.2')).toMatchObject({ ok: true })
    expect(h.starts[0].f).toMatchObject({ target: '127.0.0.2', port: 8000 })
  })
  it('asks the gate on every open, and never from a timer once no tab is left', async () => {
    const h = harness()
    const a = await up(h)
    await h.open('tab-2')
    expect(h.gateAsks).toEqual(['rt_1', 'rt_1'])
    h.starts[0].fwd.end(sshErr('ssh-network'))
    await advance(10)
    h.reg.release(a.forwardId, 'tab-1')
    h.reg.release(a.forwardId, 'tab-2')
    await advance(120_000)
    expect(h.gateAsks).toEqual(['rt_1', 'rt_1'])
    expect(h.starts).toHaveLength(1)
  })
})

describe('the forward’s start (§7.4)', () => {
  it('takes the remote port’s own number when it is free here, says connecting at once, and is up when ssh listens', async () => {
    const h = harness()
    const a = await h.open('tab-1')
    expect(a).toMatchObject({ ok: true, local: 5173, ipv6: true, state: { kind: 'connecting' } })
    await advance(200)
    expect(h.starts).toHaveLength(1)
    expect(h.starts[0]).toMatchObject({ t: SSH, f: { local: 5173, ipv6: true, target: 'localhost', port: 5173 } })
    expect(h.last()).toEqual({ forwardId: a.ok ? a.forwardId : '', local: 5173, state: { kind: 'up', blocked: false } })
  })
  it('takes another port when that number is taken here', async () => {
    const h = harness()
    h.busy.add(5173)
    const a = await up(h)
    expect(a.local).toBe(40001)
    expect(h.starts[0].f).toMatchObject({ local: 40001, port: 5173 })
  })
  // Remote verification (A4 on a Mac paired with itself): the forward took the dev server's port a moment before the
  // server did, which then said "Port 5179 is already in use" and ended. WSL2 with mirrored networking shares its ports
  // with Windows in the same way
  it('takes another port when the remote’s ports are this computer’s own, though the number is free yet', async () => {
    const h = harness()
    h.here.add(OK)
    const a = await up(h)
    expect(a.local).toBe(40001)
    expect(h.starts[0].f).toMatchObject({ local: 40001, port: 5173 })
  })
  it('is not up until ssh listens, and is given up as a drop when it never does', async () => {
    const h = harness({ ready: false })
    await h.open('tab-1')
    await advance(5_000)
    expect(h.states()).toEqual([])
    h.listening.add(5173)
    await advance(200)
    expect(h.states()).toEqual(['up'])

    const h2 = harness({ ready: false })
    await h2.open('tab-1')
    await advance(READY_CAP_MS + 200)
    expect(h2.starts[0].fwd.closed).toBe(true)
    expect(h2.states()).toEqual(['dropped'])
  })
  it('moves to another port once when its own listener could not bind, and fails when that one cannot either', async () => {
    const h = harness({ ready: false })
    const a = await h.open('tab-1')
    await advance(50)
    h.starts[0].fwd.say('bind [127.0.0.1]:5173: Address already in use')
    await advance(50)
    expect(h.starts[0].fwd.closed).toBe(true)
    expect(h.starts).toHaveLength(2)
    expect(h.starts[1].f).toMatchObject({ local: 40001, port: 5173 })
    expect(h.last()).toMatchObject({ local: 40001, state: { kind: 'connecting' } })
    h.listening.add(40001)
    await advance(200)
    expect(h.last()).toMatchObject({ local: 40001, state: { kind: 'up', blocked: false } })

    const h2 = harness({ ready: false })
    await h2.open('tab-1')
    await advance(50)
    h2.starts[0].fwd.say('bind [127.0.0.1]:5173: Address already in use')
    await advance(50)
    h2.starts[1].fwd.say('channel_setup_fwd_listener_tcpip: cannot listen to port: 40001')
    await advance(50)
    expect(h2.starts).toHaveLength(2)
    expect(h2.starts[1].fwd.closed).toBe(true)
    expect(h2.last().state).toEqual({ kind: 'failed', reason: 'ssh-network' })
    expect(a.ok).toBe(true)
  })
  it('ignores a failed bind of another port: a forward from the person’s own config', async () => {
    const h = harness()
    await h.open('tab-1')
    await advance(20)
    h.starts[0].fwd.say('bind [127.0.0.1]:5432: Address already in use')
    h.starts[0].fwd.say('channel_setup_fwd_listener_tcpip: cannot listen to port: 5432')
    h.starts[0].fwd.say('Could not request local forwarding.')
    await advance(200)
    expect(h.starts).toHaveLength(1)
    expect(h.states()).toEqual(['up'])
  })
  it('says blocked when the server’s sshd forbids the forward, once, and nothing for a refused connection', async () => {
    const h = harness()
    await up(h)
    h.starts[0].fwd.say('channel 3: open failed: connect failed: Connection refused')
    await advance(10)
    expect(h.states()).toEqual(['up'])
    h.starts[0].fwd.say('channel 4: open failed: administratively prohibited: open failed')
    h.starts[0].fwd.say('channel 5: open failed: administratively prohibited: open failed')
    await advance(10)
    expect(h.states()).toEqual(['up', 'blocked'])
    expect(h.starts[0].fwd.closed).toBe(false)
  })
  it('is blocked from its first moment when sshd says so before ssh was seen listening', async () => {
    const h = harness({ ready: false })
    await h.open('tab-1')
    await advance(50)
    h.starts[0].fwd.say('channel 2: open failed: administratively prohibited: open failed')
    h.listening.add(5173)
    await advance(200)
    expect(h.states()).toEqual(['blocked'])
  })
  it('fails with ssh’s own reason when ssh cannot start at all', async () => {
    const h = harness()
    h.failStart(new RemoteError('RUNTIME_OFFLINE', 'no ssh', { reason: 'ssh-missing' }))
    const a = await h.open('tab-1')
    await advance(50)
    expect(a).toMatchObject({ ok: true, state: { kind: 'connecting' } })
    expect(h.last().state).toEqual({ kind: 'failed', reason: 'ssh-missing' })
  })
})

// Review Focus 2: two tabs, one forward, one closes mid-load
describe('tabs sharing a forward (§7.4)', () => {
  it('starts one ssh for two tabs on the same port, and ends it when the last one lets go', async () => {
    const h = harness({ ready: false })
    const a = await h.open('tab-1')
    const b = await h.open('tab-2')
    if (!a.ok || !b.ok) throw new Error('refused')
    expect(b.forwardId).toBe(a.forwardId)
    expect(b.local).toBe(a.local)
    await advance(50)
    expect(h.starts).toHaveLength(1)
    // The first lets go while the forward is still connecting
    h.reg.release(a.forwardId, 'tab-1')
    expect(h.starts[0].fwd.closed).toBe(false)
    // A tab that never opened it, and the same tab again, change nothing
    h.reg.release(a.forwardId, 'tab-9')
    h.reg.release(a.forwardId, 'tab-1')
    expect(h.starts[0].fwd.closed).toBe(false)
    expect(h.reg.size()).toBe(1)
    h.reg.release(a.forwardId, 'tab-2')
    expect(h.starts[0].fwd.closed).toBe(true)
    expect(h.reg.size()).toBe(0)
    h.reg.release(a.forwardId, 'tab-2')
    h.reg.release('no-such-forward', 'tab-2')
    await advance(60_000)
    expect(h.starts).toHaveLength(1)
    expect(h.emitted).toEqual([])
  })
  it('two opens at the same moment still share one', async () => {
    const h = harness()
    const [a, b] = await Promise.all([h.open('tab-1'), h.open('tab-2')])
    await advance(200)
    expect(a.ok && b.ok && a.forwardId === b.forwardId).toBe(true)
    expect(h.starts).toHaveLength(1)
  })
  it('gives each of a Runtime’s ports, each target and each Runtime its own, and none of them a port another already has here', async () => {
    const h = harness()
    const a = await up(h, 'tab-1', 5173)
    const b = await up(h, 'tab-2', 3000)
    const c = await up(h, 'tab-3', 5173, 'rt_2')
    const d = await h.open('tab-4', 5173, 'rt_1', '127.0.0.2')
    if (!d.ok) throw new Error('refused')
    expect(new Set([a.forwardId, b.forwardId, c.forwardId, d.forwardId]).size).toBe(4)
    expect(h.starts).toHaveLength(4)
    // 5173 is the first one's here, whatever the probe says while its ssh is still starting: the others moved
    expect([a.local, b.local, c.local, d.local]).toEqual([5173, 3000, 40001, 40002])
  })
  it('a tab let go before ssh started never leaves an ssh behind', async () => {
    const h = harness()
    const a = await h.open('tab-1')
    if (!a.ok) throw new Error('refused')
    h.reg.release(a.forwardId, 'tab-1')
    await advance(200)
    expect(h.starts.every((s) => s.fwd.closed)).toBe(true)
    expect(h.reg.size()).toBe(0)
    expect(h.emitted).toEqual([])
  })
})

describe('a drop and its restarts (§7.4)', () => {
  it('says dropped and starts again on the same port, two seconds later', async () => {
    const h = harness()
    await up(h)
    h.starts[0].fwd.end(sshErr('ssh-network'))
    await advance(10)
    expect(h.last().state).toEqual({ kind: 'dropped' })
    await advance(RESTART_FIRST_MS - 100)
    expect(h.starts).toHaveLength(1)
    await advance(300)
    expect(h.starts).toHaveLength(2)
    expect(h.starts[1].f).toMatchObject({ local: 5173, port: 5173 })
    expect(h.last()).toMatchObject({ local: 5173, state: { kind: 'up', blocked: false } })
    expect(h.states()).toEqual(['up', 'dropped', 'up'])
  })
  it('moves to another port when its own is no longer free, and says which', async () => {
    const h = harness()
    await up(h)
    h.starts[0].fwd.end(sshErr('ssh-network'))
    await advance(10)
    h.busy.add(5173)
    await advance(RESTART_FIRST_MS + 300)
    expect(h.starts[1].f).toMatchObject({ local: 40001, port: 5173 })
    expect(h.last()).toMatchObject({ local: 40001, state: { kind: 'up' } })
  })
  it('a clean exit nobody asked for is a drop too', async () => {
    const h = harness()
    await up(h)
    h.starts[0].fwd.end(null)
    await advance(10)
    expect(h.last().state).toEqual({ kind: 'dropped' })
  })
  it('tries again after 10 s, then every 30 s, while it keeps dropping before it is up', async () => {
    const h = harness()
    await up(h)
    h.listening.clear()
    const times: number[] = []
    const t0 = Date.now()
    const dropNow = async (): Promise<void> => {
      h.starts[h.starts.length - 1].fwd.end(sshErr('ssh-network'))
      await advance(1)
    }
    await dropNow()
    for (let i = 0; i < 4; i++) {
      const before = h.starts.length
      for (let waited = 0; waited < 60_000 && h.starts.length === before; waited += 100) await advance(100)
      times.push(Date.now() - t0)
      await dropNow()
    }
    const gaps = times.map((t, i) => t - (i === 0 ? 0 : times[i - 1]))
    expect(gaps[0]).toBeGreaterThanOrEqual(RESTART_FIRST_MS)
    expect(gaps[0]).toBeLessThan(RESTART_FIRST_MS + 500)
    expect(gaps[1]).toBeGreaterThanOrEqual(RESTART_STEPS_MS[0])
    expect(gaps[1]).toBeLessThan(RESTART_STEPS_MS[0] + 500)
    for (const g of gaps.slice(2)) {
      expect(g).toBeGreaterThanOrEqual(RESTART_STEPS_MS[1])
      expect(g).toBeLessThan(RESTART_STEPS_MS[1] + 500)
    }
  })
  it('starts the sequence over after a minute up, and carries on from where it was after less', async () => {
    const h = harness()
    await up(h)
    // First drop: 2 s. It comes up, and drops again within the minute: the next wait is 10 s, not 2
    h.starts[0].fwd.end(sshErr('ssh-network'))
    await advance(RESTART_FIRST_MS + 300)
    expect(h.starts).toHaveLength(2)
    await advance(5_000)
    h.starts[1].fwd.end(sshErr('ssh-network'))
    await advance(RESTART_FIRST_MS + 300)
    expect(h.starts).toHaveLength(2)
    await advance(RESTART_STEPS_MS[0])
    expect(h.starts).toHaveLength(3)
    // Up for a minute: the next drop waits 2 s again
    await advance(STEADY_MS + 1_000)
    h.starts[2].fwd.end(sshErr('ssh-network'))
    await advance(RESTART_FIRST_MS + 300)
    expect(h.starts).toHaveLength(4)
  })
  it('never starts two of one Runtime’s forwards less than 10 s apart when restarting, and leaves another Runtime’s alone', async () => {
    const h = harness()
    h.gates.rt_2 = { ...OK, ssh: { destination: 'other-box', knownHostsFile: SSH.knownHostsFile } }
    await up(h, 'tab-1', 5173)
    await up(h, 'tab-2', 3000)
    await up(h, 'tab-3', 8080)
    await up(h, 'tab-4', 9000, 'rt_2')
    const first = h.starts.length
    const t0 = Date.now()
    for (const s of h.starts) s.fwd.end(sshErr('ssh-network'))
    await advance(60_000)
    const again = h.starts.slice(first)
    expect(again).toHaveLength(4)
    const mine = again.filter((s) => s.t.destination === 'build-box').map((s) => s.at)
    expect(mine).toHaveLength(3)
    expect(mine[0] - t0).toBeLessThan(RESTART_FIRST_MS + 500)
    for (let i = 1; i < mine.length; i++) expect(mine[i] - mine[i - 1]).toBeGreaterThanOrEqual(RESTART_GAP_MS)
    // The other Runtime's restart came on its own two seconds, not behind this one's line
    const other = again.find((s) => s.t.destination === 'other-box')!
    expect(other.at - t0).toBeLessThan(RESTART_FIRST_MS + 500)
  })
  it('restarts one Runtime’s forwards one at a time: the next waits until the one before is up or over', async () => {
    const h = harness()
    await up(h, 'tab-1', 5173)
    await up(h, 'tab-2', 3000)
    h.setReady(false)
    h.listening.clear()
    for (const s of h.starts) s.fwd.end(sshErr('ssh-network'))
    // The first restart never gets as far as listening: the second does not start beside it, gap or no gap
    await advance(RESTART_FIRST_MS + RESTART_GAP_MS + 3_000)
    expect(h.starts).toHaveLength(3)
    // It is given up, and only then is it the second one's turn
    await advance(READY_CAP_MS)
    expect(h.starts.length).toBeGreaterThanOrEqual(4)
    expect(h.starts[3].f.port).not.toBe(h.starts[2].f.port)
  })
  it('waits while the Runtime’s link is known to be down, and starts 10 s after it is back', async () => {
    const h = harness()
    await up(h)
    h.gates.rt_1 = { ...OK, offline: true }
    h.starts[0].fwd.end(sshErr('ssh-network'))
    await advance(60_000)
    expect(h.starts).toHaveLength(1)
    expect(h.last().state).toEqual({ kind: 'dropped' })
    h.gates.rt_1 = OK
    const back = Date.now()
    // Not on the link's heels: its own reconnect was a connection to the same sshd a moment ago
    await advance(RESTART_AFTER_LINK_MS - 100)
    expect(h.starts).toHaveLength(1)
    await advance(LINK_POLL_MS + 300)
    expect(h.starts).toHaveLength(2)
    expect(h.starts[1].at - back).toBeGreaterThanOrEqual(RESTART_AFTER_LINK_MS)
    expect(h.last().state).toEqual({ kind: 'up', blocked: false })
  })
  it('a link nobody has asked about yet is not a link that is down', async () => {
    const h = harness()
    h.gates.rt_1 = { ...OK, offline: null }
    await up(h)
    h.starts[0].fwd.end(sshErr('ssh-network'))
    await advance(RESTART_FIRST_MS + 300)
    expect(h.starts).toHaveLength(2)
  })
  it('does not retry a reason that waiting will not cure', async () => {
    for (const reason of ['ssh-auth', 'ssh-host-key-unknown', 'ssh-host-key-changed', 'ssh-missing']) {
      const h = harness()
      await up(h)
      h.starts[0].fwd.end(sshErr(reason))
      await advance(120_000)
      expect(h.starts, reason).toHaveLength(1)
      expect(h.last().state, reason).toEqual({ kind: 'failed', reason })
    }
  })
  it('stops when the Runtime no longer passes the gate, and says why', async () => {
    const cases: Array<[PreviewGate, string]> = [
      [{ ok: false, code: 'RUNTIME_READ_ONLY', message: '' }, 'read-only'],
      [{ ok: false, code: 'RUNTIME_SSH_ONLY', message: '' }, 'ssh-only'],
      [{ ok: false, code: 'RUNTIME_NOT_FOUND', message: '' }, 'gone']
    ]
    for (const [gate, reason] of cases) {
      const h = harness()
      await up(h)
      h.gates.rt_1 = gate
      h.starts[0].fwd.end(sshErr('ssh-network'))
      await advance(120_000)
      expect(h.starts, reason).toHaveLength(1)
      expect(h.last().state, reason).toEqual({ kind: 'failed', reason })
    }
  })
  it('ignores what a replaced ssh says or how it ends', async () => {
    const h = harness()
    await up(h)
    h.starts[0].fwd.end(sshErr('ssh-network'))
    await advance(RESTART_FIRST_MS + 300)
    const count = h.emitted.length
    h.starts[0].fwd.say('channel 4: open failed: administratively prohibited: open failed')
    h.starts[0].fwd.say('bind [127.0.0.1]:5173: Address already in use')
    await advance(50)
    expect(h.emitted).toHaveLength(count)
    expect(h.starts).toHaveLength(2)
  })
})

// Remote short resources design §5.8: restarts that never hold have an end, and a person's Retry starts them over
describe('a forward that keeps dropping stops', () => {
  const drop = async (h: ReturnType<typeof harness>): Promise<void> => {
    h.starts[h.starts.length - 1].fwd.end(sshErr('ssh-network'))
    await advance(1)
  }
  /** Waits for the next restart, at most a minute. */
  const restarted = async (h: ReturnType<typeof harness>): Promise<boolean> => {
    const before = h.starts.length
    for (let waited = 0; waited < 60_000 && h.starts.length === before; waited += 100) await advance(100)
    return h.starts.length > before
  }
  /** Drops it and lets it restart, `n` times: each restart comes up and is dropped before it was up a minute. */
  const dropAndRestart = async (h: ReturnType<typeof harness>, n: number): Promise<void> => {
    for (let i = 0; i < n; i++) {
      await drop(h)
      expect(await restarted(h), `restart ${i + 1}`).toBe(true)
    }
  }

  it('after twenty restarts in a row that did not hold, the next drop ends it: failed, with its own reason, and nothing starts again', async () => {
    expect(RESTART_MAX).toBe(20)
    const h = harness()
    await up(h)
    await dropAndRestart(h, RESTART_MAX)
    expect(h.starts).toHaveLength(1 + RESTART_MAX)
    expect(h.last().state).toEqual({ kind: 'up', blocked: false })
    await drop(h)
    expect(h.last().state).toEqual({ kind: 'failed', reason: 'gave-up' })
    const asks = h.gateAsks.length
    await advance(30 * 60_000)
    expect(h.starts).toHaveLength(1 + RESTART_MAX)
    expect(h.gateAsks).toHaveLength(asks)
    expect(h.starts[h.starts.length - 1].fwd.closed).toBe(false) // it ended by itself; nothing was left running to close
  })

  it('one that never listens at all is ended the same way', async () => {
    const h = harness({ ready: false })
    const a = await h.open('tab-1')
    expect(a.ok).toBe(true)
    // Each start is given up as a drop after its twenty seconds, then waits its turn: well inside two minutes a round
    for (let i = 0; i < 60 && h.last()?.state.kind !== 'failed'; i++) await advance(60_000)
    expect(h.last().state).toEqual({ kind: 'failed', reason: 'gave-up' })
    expect(h.starts).toHaveLength(1 + RESTART_MAX)
  })

  it('a forward that stays up a minute between its drops never ends', async () => {
    const h = harness()
    await up(h)
    for (let i = 0; i < RESTART_MAX + 10; i++) {
      await drop(h)
      expect(await restarted(h)).toBe(true)
      await advance(STEADY_MS + 1_000)
    }
    expect(h.last().state).toEqual({ kind: 'up', blocked: false })
    expect(h.starts).toHaveLength(1 + RESTART_MAX + 10)
  })

  it('waiting for the Runtime’s link is not counted and does not end: the forward comes back with the link', async () => {
    const h = harness()
    await up(h)
    await dropAndRestart(h, RESTART_MAX - 1)
    // The link goes down: the twentieth restart waits for it, for as long as it takes
    h.gates.rt_1 = { ...OK, offline: true }
    await drop(h)
    await advance(60 * 60_000)
    expect(h.last().state).toEqual({ kind: 'dropped' })
    expect(h.starts).toHaveLength(RESTART_MAX)
    h.gates.rt_1 = OK
    await advance(LINK_POLL_MS + RESTART_AFTER_LINK_MS + RESTART_GAP_MS)
    expect(h.starts).toHaveLength(1 + RESTART_MAX)
    expect(h.last().state).toEqual({ kind: 'up', blocked: false })
  })

  it('Retry starts a given-up forward at once, and its restarts are counted from the start again', async () => {
    const h = harness()
    const a = await up(h)
    await dropAndRestart(h, RESTART_MAX)
    await drop(h)
    expect(h.last().state).toEqual({ kind: 'failed', reason: 'gave-up' })
    // The person comes back to it a minute later (so the Runtime's ten seconds between restarts play no part below)
    await advance(60_000)
    h.reg.retry(a.forwardId)
    await advance(200)
    expect(h.starts).toHaveLength(2 + RESTART_MAX)
    expect(h.states().slice(-3)).toEqual(['failed:gave-up', 'connecting', 'up'])
    // The next drop is a first one: two seconds, and twenty more restarts before it ends again
    await drop(h)
    expect(h.last().state).toEqual({ kind: 'dropped' })
    await advance(RESTART_FIRST_MS + 300)
    expect(h.starts).toHaveLength(3 + RESTART_MAX)
    await dropAndRestart(h, RESTART_MAX - 1)
    expect(h.last().state).toEqual({ kind: 'up', blocked: false })
    await drop(h)
    expect(h.last().state).toEqual({ kind: 'failed', reason: 'gave-up' })
  })

  it('a Runtime that reconnects on the same route leaves a given-up forward to the person’s Retry', async () => {
    const h = harness()
    await up(h)
    await dropAndRestart(h, RESTART_MAX)
    await drop(h)
    h.reg.runtimeChanged('rt_1')
    await advance(60_000)
    expect(h.starts).toHaveLength(1 + RESTART_MAX)
    expect(h.last().state).toEqual({ kind: 'failed', reason: 'gave-up' })
  })
})

describe('a person’s Retry and click (§7.4)', () => {
  it('Retry starts a failed forward at once, and a dropped one without waiting its turn', async () => {
    const h = harness()
    const a = await up(h)
    h.starts[0].fwd.end(sshErr('ssh-auth'))
    await advance(10)
    h.reg.retry(a.forwardId)
    await advance(200)
    expect(h.starts).toHaveLength(2)
    expect(h.states()).toEqual(['up', 'failed:ssh-auth', 'connecting', 'up'])

    h.gates.rt_1 = { ...OK, offline: true }
    h.starts[1].fwd.end(sshErr('ssh-network'))
    await advance(30_000)
    expect(h.starts).toHaveLength(2)
    h.reg.retry(a.forwardId)
    await advance(200)
    expect(h.starts).toHaveLength(3)
  })
  it('Retry on a blocked forward makes a new connection, which is how a changed sshd setting is found', async () => {
    const h = harness()
    const a = await up(h)
    h.starts[0].fwd.say('channel 4: open failed: administratively prohibited: open failed')
    await advance(10)
    h.reg.retry(a.forwardId)
    await advance(200)
    expect(h.starts[0].fwd.closed).toBe(true)
    expect(h.starts).toHaveLength(2)
    expect(h.last().state).toEqual({ kind: 'up', blocked: false })
  })
  it('Retry on a forward that is up and well, or still connecting, changes nothing', async () => {
    const h = harness({ ready: false })
    const a = await h.open('tab-1')
    if (!a.ok) throw new Error('refused')
    await advance(50)
    h.reg.retry(a.forwardId)
    await advance(50)
    expect(h.starts).toHaveLength(1)
    h.listening.add(5173)
    await advance(200)
    h.reg.retry(a.forwardId)
    h.reg.retry('no-such-forward')
    await advance(200)
    expect(h.starts).toHaveLength(1)
    expect(h.starts[0].fwd.closed).toBe(false)
  })
  it('a Retry the gate refuses says why instead of starting', async () => {
    const h = harness()
    const a = await up(h)
    h.starts[0].fwd.end(sshErr('ssh-auth'))
    await advance(10)
    h.gates.rt_1 = { ok: false, code: 'RUNTIME_READ_ONLY', message: '' }
    h.reg.retry(a.forwardId)
    await advance(200)
    expect(h.starts).toHaveLength(1)
    expect(h.last().state).toEqual({ kind: 'failed', reason: 'read-only' })
  })
  it('a second tab opening a forward that waits to restart starts it at once', async () => {
    const h = harness()
    await up(h)
    h.gates.rt_1 = { ...OK, offline: true }
    h.starts[0].fwd.end(sshErr('ssh-network'))
    await advance(20_000)
    expect(h.starts).toHaveLength(1)
    const b = await h.open('tab-2')
    await advance(200)
    expect(b).toMatchObject({ ok: true, local: 5173 })
    expect(h.starts).toHaveLength(2)
  })
})

describe('a Runtime that changes (§7.4)', () => {
  it('ends its forwards when it is removed or stops passing the gate', async () => {
    const h = harness()
    await up(h)
    await up(h, 'tab-2', 5173, 'rt_2')
    h.gates.rt_1 = { ok: false, code: 'RUNTIME_NOT_FOUND', message: '' }
    h.reg.runtimeChanged('rt_1')
    await advance(50)
    expect(h.starts[0].fwd.closed).toBe(true)
    expect(h.starts[1].fwd.closed).toBe(false)
    expect(h.last().state).toEqual({ kind: 'failed', reason: 'gone' })
    await advance(120_000)
    expect(h.starts).toHaveLength(2)
  })
  it('starts again at once on the new route when it was paired again, and is left alone when the route is the same', async () => {
    const h = harness()
    await up(h)
    h.reg.runtimeChanged('rt_1')
    await advance(50)
    expect(h.starts).toHaveLength(1)
    expect(h.starts[0].fwd.closed).toBe(false)
    const moved: SshTarget = { destination: 'build-box-2', knownHostsFile: SSH.knownHostsFile }
    h.gates.rt_1 = { ...OK, ssh: moved }
    h.reg.runtimeChanged('rt_1')
    await advance(200)
    expect(h.starts[0].fwd.closed).toBe(true)
    expect(h.starts).toHaveLength(2)
    expect(h.starts[1].t).toEqual(moved)
    expect(h.last().state).toEqual({ kind: 'up', blocked: false })
  })
  it('starts again when a Runtime that stopped passing the gate passes it once more, on the same route or not', async () => {
    const h = harness()
    await up(h)
    h.gates.rt_1 = { ok: false, code: 'RUNTIME_READ_ONLY', message: '' }
    h.reg.runtimeChanged('rt_1')
    await advance(50)
    expect(h.last().state).toEqual({ kind: 'failed', reason: 'read-only' })
    h.gates.rt_1 = OK
    h.reg.runtimeChanged('rt_1')
    await advance(200)
    expect(h.starts).toHaveLength(2)
    expect(h.last().state).toEqual({ kind: 'up', blocked: false })
  })
  it('leaves a forward that failed for ssh’s own reason to the person’s Retry when the route is the same', async () => {
    const h = harness()
    await up(h)
    h.starts[0].fwd.end(sshErr('ssh-auth'))
    await advance(10)
    h.reg.runtimeChanged('rt_1')
    await advance(200)
    expect(h.starts).toHaveLength(1)
    expect(h.last().state).toEqual({ kind: 'failed', reason: 'ssh-auth' })
  })
})

describe('the ports a remote page may move to (§7.5)', () => {
  it('are this Runtime’s forwards that a page may be on: up or reconnecting, never another Runtime’s', async () => {
    const h = harness()
    await up(h, 'tab-1', 5173)
    h.busy.add(3000)
    await up(h, 'tab-2', 3000)
    await up(h, 'tab-3', 9000, 'rt_2')
    // Each with the remote port it is: the guard tells a forward on its own number from one this computer moved
    const byLocal = (runtimeId: string): Array<{ local: number; port: number }> => h.reg.ports(runtimeId).sort((a, b) => a.local - b.local)
    expect(byLocal('rt_1')).toEqual([
      { local: 5173, port: 5173 },
      { local: 40001, port: 3000 }
    ])
    expect(byLocal('rt_2')).toEqual([{ local: 9000, port: 9000 }])
    expect(byLocal('rt_9')).toEqual([])
    h.starts[0].fwd.end(sshErr('ssh-network'))
    await advance(10)
    expect(byLocal('rt_1').map((p) => p.local)).toEqual([5173, 40001])
    h.starts[1].fwd.end(sshErr('ssh-auth'))
    await advance(10)
    expect(byLocal('rt_1')).toEqual([{ local: 5173, port: 5173 }])
  })
  it('has none while a forward has never been up', async () => {
    const h = harness({ ready: false })
    await h.open('tab-1')
    await advance(50)
    expect(h.reg.ports('rt_1')).toEqual([])
  })
})

describe('a tab whose page moved to another of the Runtime’s forwards (§7.5)', () => {
  it('becomes a user of the forward on that local port, so the forward outlives the tab it was opened for', async () => {
    const h = harness()
    h.busy.add(8080)
    const a = await up(h, 'tab-1', 5173)
    const b = await up(h, 'tab-2', 8080)
    const j = h.reg.join({ runtimeId: 'rt_1', local: b.local, user: 'tab-1' })
    expect(j).toEqual({ ok: true, forwardId: b.forwardId, target: 'localhost', port: 8080, local: 40001, ipv6: true, state: { kind: 'up', blocked: false } })
    // The tab it was opened for closes: the tab that moved onto it still uses it
    h.reg.release(b.forwardId, 'tab-2')
    expect(h.starts[1].fwd.closed).toBe(false)
    h.reg.release(b.forwardId, 'tab-1')
    expect(h.starts[1].fwd.closed).toBe(true)
    // Its own forward was never touched
    expect(h.starts[0].fwd.closed).toBe(false)
    h.reg.release(a.forwardId, 'tab-1')
    expect(h.reg.size()).toBe(0)
  })
  it('never starts a forward, asks no gate, and says nothing: a port that is no forward of this Runtime is refused', async () => {
    const h = harness()
    await up(h, 'tab-1', 5173)
    await up(h, 'tab-3', 9000, 'rt_2')
    const asks = h.gateAsks.length
    const said = h.emitted.length
    // Nobody's forward, another Runtime's forward, and this Runtime's remote port under a number it is not on here
    expect(h.reg.join({ runtimeId: 'rt_1', local: 7000, user: 'tab-1' })).toEqual({ ok: false })
    expect(h.reg.join({ runtimeId: 'rt_1', local: 9000, user: 'tab-1' })).toEqual({ ok: false })
    expect(h.reg.join({ runtimeId: 'rt_9', local: 5173, user: 'tab-1' })).toEqual({ ok: false })
    await advance(60_000)
    expect(h.starts).toHaveLength(2)
    expect(h.gateAsks).toHaveLength(asks)
    expect(h.emitted).toHaveLength(said)
    // The refused tab is no user of the other Runtime's forward
    const other = await h.open('tab-3', 9000, 'rt_2')
    if (!other.ok) throw new Error('refused')
    h.reg.release(other.forwardId, 'tab-3')
    expect(h.starts[1].fwd.closed).toBe(true)
  })
  it('is one of the forwards a page may be on: reconnecting counts, one that was never up or has failed does not', async () => {
    const h = harness()
    const a = await up(h, 'tab-1', 5173)
    h.starts[0].fwd.end(sshErr('ssh-network'))
    await advance(10)
    expect(h.reg.join({ runtimeId: 'rt_1', local: a.local, user: 'tab-2' })).toMatchObject({ ok: true, state: { kind: 'dropped' } })
    h.setReady(false)
    const c = await h.open('tab-3', 3000)
    await advance(50)
    if (!c.ok) throw new Error('refused')
    expect(h.reg.join({ runtimeId: 'rt_1', local: c.local, user: 'tab-2' })).toEqual({ ok: false })
    const d = await up(h, 'tab-4', 9000, 'rt_2')
    h.starts[h.starts.length - 1].fwd.end(sshErr('ssh-auth'))
    await advance(10)
    expect(h.reg.join({ runtimeId: 'rt_2', local: d.local, user: 'tab-2' })).toEqual({ ok: false })
  })
})

describe('two forwards asked for a moment apart (final review 5)', () => {
  it('never get the same local port, though the probe of the first has not answered when the second asks', async () => {
    const h = harness({ probeMs: 20 })
    const a = h.open('t1', 5173, 'rt_1')
    const b = h.open('t2', 5173, 'rt_2')
    await advance(300)
    const [ra, rb] = await Promise.all([a, b])
    if (!ra.ok || !rb.ok) throw new Error('refused')
    expect(ra.local).toBe(5173)
    expect(rb.local).not.toBe(5173)
    expect(h.starts.map((s) => s.f.local).sort()).toEqual([rb.local, 5173].sort())
  })
  it('nor the same number the system found free for both', async () => {
    const h = harness()
    h.busy.add(5173)
    h.busy.add(3000)
    h.frees.push(41000, 41000, 41001)
    const a = h.open('t1', 5173)
    const b = h.open('t2', 3000)
    await advance(300)
    const [ra, rb] = await Promise.all([a, b])
    if (!ra.ok || !rb.ok) throw new Error('refused')
    expect([ra.local, rb.local].sort()).toEqual([41000, 41001])
  })
})

describe('a local port that cannot be had (final review, set aside by the reviewer)', () => {
  it('fails the open and leaves no forward behind, so the next open of the same address starts afresh', async () => {
    const h = harness()
    h.busy.add(5173)
    h.failFree(new Error('EMFILE'))
    const a = await h.open('tab-1')
    expect(a).toMatchObject({ ok: false, code: 'NO_LOCAL_PORT' })
    expect(h.reg.size()).toBe(0)
    expect(h.starts).toHaveLength(0)
    h.failFree(null)
    const b = await h.open('tab-1')
    await advance(200)
    expect(b.ok).toBe(true)
    expect(h.starts).toHaveLength(1)
  })
  it('a second tab that asked while the first was failing is told the same, and holds nothing', async () => {
    const h = harness({ probeMs: 20 })
    h.busy.add(5173)
    h.failFree(new Error('EMFILE'))
    const a = h.open('tab-1')
    await advance(5)
    const b = h.open('tab-2')
    await advance(100)
    expect(await a).toMatchObject({ ok: false, code: 'NO_LOCAL_PORT' })
    expect(await b).toMatchObject({ ok: false, code: 'NO_LOCAL_PORT' })
    expect(h.reg.size()).toBe(0)
  })
  it('a restart that cannot get one is a drop like any other: it is tried again by the pacing', async () => {
    const h = harness()
    const a = await up(h)
    // Its own number is taken here while it is down, and the system has no other
    h.listening.clear()
    h.busy.add(a.local)
    h.failFree(new Error('EMFILE'))
    h.starts[0].fwd.end(sshErr('ssh-network'))
    await advance(RESTART_FIRST_MS + 50)
    expect(h.starts).toHaveLength(1)
    expect(h.last().state.kind).toBe('dropped')
    h.failFree(null)
    await advance(RESTART_STEPS_MS[0] + RESTART_GAP_MS + 500)
    expect(h.starts).toHaveLength(2)
    expect(h.starts[1].f.local).not.toBe(a.local)
  })
})

describe('every use of a tab given back at once (final review 12)', () => {
  it('a closed tab leaves no forward it used: the one its page was on and the ones it came from', async () => {
    const h = harness()
    const a = await up(h, 'tab-1', 5173)
    const b = await up(h, 'tab-2', 8080)
    expect(h.reg.join({ runtimeId: 'rt_1', local: b.local, user: 'tab-1' }).ok).toBe(true)
    h.reg.releaseUser('tab-1')
    // 5173 was tab-1's alone and ends; 8080 is still tab-2's
    expect(h.starts[0].fwd.closed).toBe(true)
    expect(h.starts[1].fwd.closed).toBe(false)
    expect(h.reg.size()).toBe(1)
    h.reg.releaseUser('tab-2')
    expect(h.reg.size()).toBe(0)
    // A tab that uses nothing changes nothing
    h.reg.releaseUser('tab-9')
    expect(a.ok && b.ok).toBe(true)
  })
})

describe('what a remote guest may load (final review 1)', () => {
  it('the local ports of the Runtime’s forwards that run or will run again: not one that failed, not another Runtime’s', async () => {
    const h = harness()
    const a = await up(h, 'tab-1', 5173)
    const b = await up(h, 'tab-2', 3000)
    await up(h, 'tab-3', 4000, 'rt_2')
    expect(h.reg.frames('rt_1').sort()).toEqual([a.local, b.local].sort())
    // Dropped and waiting to start again: its tab is still on that address
    h.listening.clear()
    h.starts[0].fwd.end(sshErr('ssh-network'))
    await advance(10)
    expect(h.reg.frames('rt_1').sort()).toEqual([a.local, b.local].sort())
    // Failed for good: nothing listens there for the Runtime until a person retries
    h.starts[1].fwd.end(sshErr('ssh-auth'))
    await advance(10)
    expect(h.reg.frames('rt_1')).toEqual([a.local])
    expect(h.reg.frames('rt_9')).toEqual([])
  })
  it('a forward still being started counts: its tab’s first load is not refused', async () => {
    const h = harness({ ready: false })
    const a = await h.open('tab-1')
    if (!a.ok) throw new Error(a.code)
    expect(h.reg.frames('rt_1')).toEqual([a.local])
  })
})

describe('a forward that took another local port (final review 1, real check)', () => {
  it('is still known by the number it had, for as long as it has not failed', async () => {
    const h = harness()
    const a = await up(h)
    expect(h.reg.nowAt('rt_1', a.local)).toBeNull()
    // Down, and its number taken here meanwhile: it comes back on another
    h.listening.clear()
    h.busy.add(a.local)
    h.starts[0].fwd.end(sshErr('ssh-network'))
    await advance(RESTART_FIRST_MS + 300)
    const now = h.starts[1].f.local
    expect(now).not.toBe(a.local)
    expect(h.reg.nowAt('rt_1', a.local)).toBe(now)
    // Not another Runtime's, not a number it never had
    expect(h.reg.nowAt('rt_2', a.local)).toBeNull()
    expect(h.reg.nowAt('rt_1', 3000)).toBeNull()
    // Failed: nothing of the Runtime listens for it anywhere
    h.starts[1].fwd.end(sshErr('ssh-auth'))
    await advance(10)
    expect(h.reg.nowAt('rt_1', a.local)).toBeNull()
  })
  it('a number another forward of the Runtime has now is that forward’s', async () => {
    const h = harness()
    const a = await up(h, 'tab-1', 5173)
    h.listening.clear()
    h.busy.add(a.local)
    h.starts[0].fwd.end(sshErr('ssh-network'))
    await advance(RESTART_FIRST_MS + 300)
    // The old number is free again and a second forward takes it
    h.busy.delete(a.local)
    h.frees.push(a.local)
    h.busy.add(8080)
    const b = await up(h, 'tab-2', 8080)
    expect(b.local).toBe(a.local)
    expect(h.reg.nowAt('rt_1', a.local)).toBeNull()
  })
})

describe('stopAll', () => {
  it('an open that was waiting at the gate makes no forward afterwards (final review 6)', async () => {
    const h = harness({ gateMs: 5 })
    const p = h.open('tab-of-the-old-document')
    h.reg.stopAll()
    await advance(300)
    const a = await p
    expect(a.ok).toBe(false)
    expect(h.reg.size()).toBe(0)
    expect(h.starts).toHaveLength(0)
  })
  it('an open that was picking its port starts no ssh afterwards', async () => {
    const h = harness({ probeMs: 20 })
    const p = h.open('tab-of-the-old-document')
    await advance(5)
    h.reg.stopAll()
    await advance(300)
    const a = await p
    expect(a.ok).toBe(false)
    expect(h.reg.size()).toBe(0)
    expect(h.starts).toHaveLength(0)
  })
  it('ends every ssh, forgets every forward, cancels every restart, and says nothing', async () => {
    const h = harness()
    await up(h, 'tab-1', 5173)
    await up(h, 'tab-2', 3000)
    h.starts[1].fwd.end(sshErr('ssh-network'))
    await advance(10)
    const said = h.emitted.length
    h.reg.stopAll()
    expect(h.starts[0].fwd.closed).toBe(true)
    expect(h.reg.size()).toBe(0)
    await advance(120_000)
    expect(h.starts).toHaveLength(2)
    expect(h.emitted).toHaveLength(said)
  })
})

// Remote status design §7.8: this computer disconnected from the Runtime on purpose. Its forwards end at once, none
// is started again by a timer or by an answer from before the disconnect, and they come back when it is reconnected.
describe('a Runtime this computer disconnected from (remote status design §7.8)', () => {
  const CUT: PreviewGate = { ok: false, code: 'RUNTIME_DISCONNECTED', message: 'build-box is disconnected on this computer.' }

  it('stopRuntime ends its forwards at once and says why, and leaves another Runtime alone', async () => {
    const h = harness()
    const a = await up(h)
    const b = await up(h, 'tab-2', 3000)
    const c = await up(h, 'tab-3', 5173, 'rt_2')
    h.emitted.length = 0
    h.reg.stopRuntime('rt_1')
    expect(h.starts.map((s) => s.fwd.closed)).toEqual([true, true, false])
    expect(h.emitted).toEqual([
      { forwardId: a.forwardId, local: a.local, state: { kind: 'failed', reason: 'disconnected' } },
      { forwardId: b.forwardId, local: b.local, state: { kind: 'failed', reason: 'disconnected' } }
    ])
    // Nothing of it may be loaded or moved to; the other Runtime's page is as it was
    expect(h.reg.frames('rt_1')).toEqual([])
    expect(h.reg.ports('rt_1')).toEqual([])
    expect(h.reg.join({ runtimeId: 'rt_1', local: a.local, user: 'tab-9' })).toEqual({ ok: false })
    expect(h.reg.ports('rt_2')).toEqual([{ local: c.local, port: 5173 }])
  })

  // Review focus 3: what was already under way when the person disconnected
  it('a forward is not restarted: not one waiting for its turn, not one being started', async () => {
    const h = harness()
    await up(h)
    h.starts[0].fwd.end(sshErr('ssh-network'))
    await advance(100)
    expect(h.last().state).toEqual({ kind: 'dropped' })
    h.setReady(false)
    await h.open('tab-2', 3000)
    await advance(100)
    const asked = h.gateAsks.length
    h.reg.stopRuntime('rt_1')
    await advance(600_000)
    expect(h.starts).toHaveLength(2)
    expect(h.starts[1].fwd.closed).toBe(true)
    expect(h.gateAsks).toHaveLength(asked)
    expect(h.states().slice(-2)).toEqual(['failed:disconnected', 'failed:disconnected'])
  })

  it('an open whose gate answered before the disconnect starts no ssh', async () => {
    const h = harness({ gateMs: 50 })
    const opening = h.open('tab-1')
    await advance(10)
    h.reg.stopRuntime('rt_1')
    await advance(200)
    expect(await opening).toMatchObject({ ok: false, code: 'RUNTIME_DISCONNECTED' })
    expect(h.starts).toEqual([])
    expect(h.reg.size()).toBe(0)
  })

  it('a second tab that was joining a forward when the Runtime was disconnected starts no ssh either', async () => {
    const h = harness({ gateMs: 50 })
    const first = h.open('tab-1')
    await advance(200)
    expect((await first).ok).toBe(true)
    const joining = h.open('tab-2')
    await advance(10)
    h.reg.stopRuntime('rt_1')
    await advance(200)
    expect(await joining).toMatchObject({ ok: false, code: 'RUNTIME_DISCONNECTED' })
    expect(h.starts).toHaveLength(1)
  })

  it('a change of the Runtime asked about before the disconnect starts nothing after it', async () => {
    const h = harness({ gateMs: 50 })
    const opening = h.open('tab-1')
    await advance(200)
    await opening
    // Paired again on another route: the gate is asked, and its answer is from before the disconnect
    h.gates.rt_1 = { ...OK, ssh: { ...SSH, destination: 'other-box' } }
    h.reg.runtimeChanged('rt_1')
    await advance(10)
    h.reg.stopRuntime('rt_1')
    await advance(600_000)
    expect(h.starts).toHaveLength(1)
    expect(h.last().state).toEqual({ kind: 'failed', reason: 'disconnected' })
  })

  it('open, Retry and a changed Runtime say disconnected when the gate does, and run no ssh', async () => {
    const h = harness()
    const a = await up(h)
    h.gates.rt_1 = CUT
    expect(await h.open('tab-2', 3000)).toEqual({ ok: false, code: 'RUNTIME_DISCONNECTED', message: 'build-box is disconnected on this computer.' })
    h.reg.runtimeChanged('rt_1')
    await advance(50)
    expect(h.starts[0].fwd.closed).toBe(true)
    expect(h.last()).toEqual({ forwardId: a.forwardId, local: a.local, state: { kind: 'failed', reason: 'disconnected' } })
    h.emitted.length = 0
    h.reg.retry(a.forwardId)
    await advance(50)
    expect(h.last().state).toEqual({ kind: 'failed', reason: 'disconnected' })
    await advance(600_000)
    expect(h.starts).toHaveLength(1)
  })

  it('comes back by itself when the Runtime is reconnected', async () => {
    const h = harness()
    const a = await up(h)
    h.gates.rt_1 = CUT
    h.reg.stopRuntime('rt_1')
    await advance(50)
    h.gates.rt_1 = OK
    h.reg.runtimeChanged('rt_1')
    await advance(200)
    expect(h.starts).toHaveLength(2)
    expect(h.last()).toEqual({ forwardId: a.forwardId, local: a.local, state: { kind: 'up', blocked: false } })
  })

  it('a tab closed while it is disconnected lets its forward go as before', async () => {
    const h = harness()
    const a = await up(h)
    h.reg.stopRuntime('rt_1')
    h.reg.release(a.forwardId, 'tab-1')
    expect(h.reg.size()).toBe(0)
  })
})
