import { describe, expect, it } from 'vitest'
import { createOverview, type OverviewAsk } from './answer'
import type { MachineSample, OverviewSampler, TreeFigures } from './machine'
import type { overviewRows } from './rows'
import { GIB, type OverviewCheck } from '../../core/remote/overview'
import { stateFromLegacy } from '../../core/orchestration/legacyState'
import type { HostSession } from '../../core/orchestration/command'

const ME = 'pairing-AAA'
const NOW = 1_800_000_000_000
const MACHINE: MachineSample = {
  at: NOW - 100,
  cpu: { percent: 42, cores: 16 },
  memory: { total: 32 * GIB, available: 20 * GIB },
  disk: { free: 56 * GIB, total: 512 * GIB, where: 'projects' }
}
const CHECKS: OverviewCheck[] = [{ id: 'disk', status: 'ok' }, { id: 'agents', status: 'warn', code: 'agents.absent', params: { tools: 'codex' } }]

const session = (id: string, ptyId: string): HostSession => ({ id, kind: 'terminal', title: id, accountId: 'acc', cwd: '/work/p', alive: true, state: 'unknown', ptyId })

type Inputs = Omit<Parameters<typeof overviewRows>[0], 'caller'>
const inputs = (over: Partial<Inputs> = {}): Inputs => ({
  state: stateFromLegacy({}),
  sessions: [session('s1', 'pty-1'), session('s2', 'pty-2')],
  ptys: [
    { id: 'pty-1', pid: 100, meta: null, alive: true },
    { id: 'pty-2', pid: 200, meta: null, alive: true },
    { id: 'shell-1', pid: 300, meta: null, alive: true }
  ],
  procs: [],
  acpPid: () => null,
  startedAtOf: (s) => (s.id === 's1' ? NOW - 60_000 : NOW - 30_000),
  starterOf: (id) => (id === 's1' ? ME : undefined),
  hostStartedAt: NOW - 3_600_000,
  chatHeldByHost: () => true,
  runs: [],
  shells: [{ id: 'sh_1', owner: ME, ptyId: 'shell-1', title: 'repo' }],
  shellOpenedAt: () => NOW - 10_000,
  lspPids: [900],
  ...over
})

/** A sampler that answers a tree's figures from the pids asked for: memory is the sum of the pids in MiB, cpu the first
 *  pid over ten. */
type Deps = Parameters<typeof createOverview>[0]
const rig = (o: { trees?: 'none'; inputs?: Partial<Inputs>; hasApp?: boolean; jobContinuity?: boolean; limits?: Deps['limits']; waiting?: Deps['waiting']; update?: Deps['update']; tools?: Deps['tools']; logBytes?: Deps['logBytes'] } = {}) => {
  const asked: Array<Map<string, readonly number[]>> = []
  let checksAsked = 0
  const checksReads: number[] = []
  const sampler: OverviewSampler = {
    machine: async () => MACHINE,
    disk: async () => MACHINE.disk,
    memory: async () => MACHINE.memory,
    trees: async (roots) => {
      asked.push(new Map(roots))
      if (o.trees === 'none') return null
      const out = new Map<string, TreeFigures>()
      for (const [key, pids] of roots) out.set(key, pids.length === 0 ? { cpu: null, memory: null } : { cpu: pids[0] / 10, memory: pids.reduce((a, b) => a + b, 0) * 1024 * 1024 })
      return out
    }
  }
  const overview = createOverview({
    now: () => NOW,
    hostStartedAt: () => '2026-12-25T01:00:00.000Z',
    platform: 'linux',
    sampler,
    rowInputs: async () => inputs(o.inputs),
    jobContinuity: async () => o.jobContinuity ?? true,
    hasApp: () => o.hasApp ?? false,
    ownRss: () => 50 * 1024 * 1024,
    checks: async (reads) => (checksAsked++, checksReads.push(reads), CHECKS),
    ...(o.limits ? { limits: o.limits } : {}),
    ...(o.waiting ? { waiting: o.waiting } : {}),
    ...(o.update ? { update: o.update } : {}),
    ...(o.tools ? { tools: o.tools } : {}),
    ...(o.logBytes ? { logBytes: o.logBytes } : {})
  })
  return { overview, asked, checksAsked: () => checksAsked, checksReads }
}
const ask = (over: Partial<OverviewAsk> = {}): OverviewAsk => ({ rows: false, checks: false, caller: { clientId: ME, permission: 'full-control' }, ...over })

describe('a Runtime\u2019s overview, assembled', () => {
  it('without rows: the machine, the counts and no process table read', async () => {
    const r = rig()
    expect(await r.overview(ask())).toEqual({
      at: NOW,
      startedAt: '2026-12-25T01:00:00.000Z',
      platform: 'linux',
      cpu: { percent: 42, cores: 16 },
      memory: { total: 32 * GIB, available: 20 * GIB },
      disk: { free: 56 * GIB, total: 512 * GIB, where: 'projects' },
      jobContinuity: true,
      appAttached: false,
      counts: { jobs: 0, sessions: 2, held: 0, runs: 0, terminals: 1 },
      rowUsage: false
    })
    expect(r.asked).toEqual([])
    expect(r.checksAsked()).toBe(0)
  })

  it('with rows: each row carries the figures of its own roots, and no root pid leaves', async () => {
    const r = rig()
    const o = await r.overview(ask({ rows: true }))
    expect(o.rowUsage).toBe(true)
    expect(o.rows).toEqual([
      { kind: 'session', id: 's1', name: 's1', by: 'you', startedAt: NOW - 60_000, cpu: 10, memory: 100 * 1024 * 1024, stop: 'sessions-stop' },
      { kind: 'session', id: 's2', name: 's2', by: 'runtime', startedAt: NOW - 30_000, cpu: 20, memory: 200 * 1024 * 1024, stop: 'sessions-stop' },
      { kind: 'terminal', id: 'sh_1', name: 'repo', by: 'you', startedAt: NOW - 10_000, cpu: 30, memory: 300 * 1024 * 1024, stop: 'terminals-close' }
    ])
    expect(o.more).toBe(0)
    expect(JSON.stringify(o)).not.toContain('roots')
    expect(r.asked).toHaveLength(1)
  })

  it('the Host\u2019s own memory is its resident size and its language servers\u2019 trees', async () => {
    const o = await rig().overview(ask({ rows: true }))
    expect(o.own).toEqual({ memory: (50 + 900) * 1024 * 1024 })
    const none = await rig({ inputs: { lspPids: [] } }).overview(ask({ rows: true }))
    expect(none.own).toEqual({ memory: 50 * 1024 * 1024 })
  })

  it('a row whose process is gone has no figures, and the others keep theirs', async () => {
    const o = await rig({ inputs: { ptys: [{ id: 'pty-1', pid: 100, meta: null, alive: true }] } }).overview(ask({ rows: true }))
    expect(o.rows?.map((x) => [x.id, x.cpu, x.memory])).toEqual([
      ['s1', 10, 100 * 1024 * 1024],
      ['s2', null, null],
      ['sh_1', null, null]
    ])
  })

  it('where no process table can be read the rows come without figures, and say so', async () => {
    const o = await rig({ trees: 'none' }).overview(ask({ rows: true }))
    expect(o.rowUsage).toBe(false)
    expect(o.rows?.map((x) => [x.cpu, x.memory])).toEqual([[null, null], [null, null], [null, null]])
    expect(o.own).toEqual({ memory: null })
    expect(o.counts).toEqual({ jobs: 0, sessions: 2, held: 0, runs: 0, terminals: 1 })
  })

  it('checks are run only when asked for', async () => {
    const r = rig()
    expect(await r.overview(ask({ rows: true }))).not.toHaveProperty('checks')
    expect(r.checksAsked()).toBe(0)
    expect((await r.overview(ask({ checks: true }))).checks).toEqual(CHECKS)
    expect(r.checksAsked()).toBe(1)
  })

  // Remote logs and diagnosis design §5.9
  it('the tools and the size of the logs come with the checks, the logs to full control alone', async () => {
    const tools = async () => [{ name: 'Git', version: '2.43.0' }]
    const r = rig({ tools, logBytes: async () => 1234 })
    expect(await r.overview(ask({ checks: true }))).toMatchObject({ tools: [{ name: 'Git', version: '2.43.0' }], logs: { bytes: 1234 } })
    const light = await r.overview(ask({ rows: true }))
    expect(light).not.toHaveProperty('tools')
    expect(light).not.toHaveProperty('logs')
    const reader = await r.overview(ask({ checks: true, caller: { clientId: ME, permission: 'read-only' } }))
    expect(reader).toHaveProperty('tools')
    expect(reader).not.toHaveProperty('logs')
    const broken = await rig({ tools: () => Promise.reject(new Error('x')), logBytes: () => Promise.reject(new Error('x')) }).overview(ask({ checks: true }))
    expect(broken.checks).toEqual(CHECKS)
    expect(broken).not.toHaveProperty('tools')
    expect(broken).not.toHaveProperty('logs')
  })

  it('says whether the remote\u2019s own app is attached and whether Jobs carry on over a restart', async () => {
    const o = await rig({ hasApp: true, jobContinuity: false }).overview(ask())
    expect([o.appAttached, o.jobContinuity]).toEqual([true, false])
  })

  it('a read-only caller is told of no terminal and may end nothing', async () => {
    const o = await rig().overview(ask({ rows: true, caller: { clientId: ME, permission: 'read-only' } }))
    expect(o.counts.terminals).toBeNull()
    expect(o.rows?.map((x) => [x.kind, x.stop])).toEqual([['session', null], ['session', null]])
  })

  it('rows past the limit are counted in `more`', async () => {
    const sessions = Array.from({ length: 205 }, (_, n) => session(`s${n}`, `pty-${n}`))
    const o = await rig({ inputs: { sessions, shells: [] } }).overview(ask({ rows: true }))
    expect(o.rows).toHaveLength(200)
    expect(o.more).toBe(5)
    expect(o.counts.sessions).toBe(205)
  })
})

// Remote short resources design §5.3, §5.10
describe('a Runtime\u2019s overview: limits, what waits, and what the asker reads', () => {
  const LIMITS = { jobWorkers: 6, freeDiskGb: 5, freeMemoryPercent: 5 }
  const HOLD = { why: 'memory' as const, total: 32 * GIB, available: 1 * GIB, keepPercent: 5 }

  it('carries the limits of a computer used as a remote, and what waits and why', async () => {
    const r = rig({ limits: async () => LIMITS, waiting: async () => ({ n: 3, hold: HOLD }) })
    const o = await r.overview(ask())
    expect(o.limits).toEqual(LIMITS)
    expect(o.waiting).toEqual({ n: 3, hold: HOLD })
  })

  it('carries no limits where there are none, and says nothing waits', async () => {
    const r = rig({ limits: async () => null, waiting: async () => ({ n: 0, hold: null }) })
    const o = await r.overview(ask())
    expect('limits' in o).toBe(false)
    expect(o.waiting).toEqual({ n: 0, hold: null })
  })

  it('carries neither when the Host cannot tell, and a read that fails costs the overview nothing', async () => {
    const bare = await rig().overview(ask())
    expect('limits' in bare).toBe(false)
    expect('waiting' in bare).toBe(false)
    const broken = await rig({ limits: async () => Promise.reject(new Error('EIO')), waiting: async () => Promise.reject(new Error('EIO')) }).overview(ask())
    expect(broken.cpu).toEqual({ percent: 42, cores: 16 })
    expect('limits' in broken).toBe(false)
    expect('waiting' in broken).toBe(false)
  })

  it('carries the newer version installed here, and a read-only caller is not told of terminals', async () => {
    const update = { installed: '1.6.0', running: '1.5.12', waiting: false, working: [{ kind: 'run' as const, name: 'dev' }], counts: { job: 0, session: 0, run: 1 }, more: 0, ends: { sessions: 1, terminals: 2, coordinated: 0 } }
    const { overview } = rig({ update: async () => update })
    expect((await overview(ask())).update).toEqual(update)
    const told = await overview(ask({ caller: { clientId: ME, permission: 'read-only' } }))
    expect(told.update?.ends).toEqual({ sessions: 1, terminals: null, coordinated: 0 })
  })

  it('says nothing of a version where none is newer, and a read that fails costs the overview nothing', async () => {
    for (const update of [undefined, async () => null, async () => Promise.reject(new Error('EIO'))])
      expect('update' in (await rig({ ...(update ? { update } : {}) }).overview(ask()))).toBe(false)
  })

  it('tells the checks what the asker reads: 1 unless it said more', async () => {
    const r = rig()
    await r.overview(ask({ checks: true }))
    await r.overview(ask({ checks: true, reads: 2 }))
    expect(r.checksReads).toEqual([1, 2])
  })
})
