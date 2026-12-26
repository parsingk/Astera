import { describe, expect, it } from 'vitest'
import { hostChecks, overviewRowInputs, stopAllOver } from './wiring'
import { createSessionStarters } from './starters'
import { overviewRows } from './rows'
import { GIB } from '../../core/remote/overview'
import { stateFromLegacy } from '../../core/orchestration/legacyState'
import type { HostSession } from '../../core/orchestration/command'
import type { LocalProbe } from '../../core/runtime/statusProbe'
import type { Dispatch, Task } from '../../core/orchestration/types'

const HOST_STARTED = '2026-12-25T00:00:00.000Z'
const T = (minute: number): number => Date.parse(HOST_STARTED) + minute * 60_000
const ME = 'pairing-AAA'

const session = (over: Partial<HostSession> & { id: string }): HostSession => ({ kind: 'terminal', title: over.id, accountId: 'acc', cwd: '/work/p', alive: true, state: 'unknown', ...over })

const LISTED: HostSession[] = [
  session({ id: 's1', ptyId: 'pty-1' }),
  session({ id: 'chat1', kind: 'chat', procId: 'proc-1' }),
  session({ id: 'agt_1', ptyId: 'pty-agt' }),
  session({ id: 'gone', ptyId: 'pty-gone', alive: false })
]

const rig = (o: { noAcp?: boolean; noChats?: boolean; bare?: boolean; whileListing?: (starters: ReturnType<typeof createSessionStarters>) => void } = {}) => {
  const starters = createSessionStarters()
  const opened: Record<string, number> = { 'pty-1': T(1), 'proc-1': T(2), 'shell-1': T(4), 'pty-agt': T(5) }
  const inputs = overviewRowInputs({
    state: () => stateFromLegacy({}),
    sessions: async () => {
      o.whileListing?.(starters)
      return LISTED
    },
    acp: o.noAcp || o.bare
      ? null
      : {
          rows: () => [session({ id: 'acp_1', kind: 'chat' }), session({ id: 'acp_old', kind: 'chat' })],
          pidOf: (id) => (id === 'acp_1' ? 901 : id === 'acp_old' ? 902 : null),
          record: (id) => (id === 'acp_1' ? ({ createdAt: new Date(T(3)).toISOString() } as never) : id === 'acp_old' ? ({ createdAt: new Date(T(-90)).toISOString(), startedAt: new Date(T(1)).toISOString() } as never) : undefined)
        },
    ptys: {
      list: () => [
        { id: 'pty-1', pid: 101, meta: null, alive: true },
        { id: 'pty-agt', pid: 103, meta: null, alive: true },
        { id: 'shell-1', pid: 104, meta: null, alive: true }
      ],
      openedAt: (id) => opened[id] ?? null
    },
    procs: { list: () => [{ id: 'proc-1', pid: 102, meta: null, alive: true }], openedAt: (id) => opened[id] ?? null },
    starters,
    hostStartedAt: () => HOST_STARTED,
    chats: o.noChats || o.bare ? null : { has: (id) => id === 'chat1' },
    serverRuns: o.bare ? null : { live: () => [{ runId: 'run_1', ptyId: 'pty-run', configName: 'dev', startedAt: T(6), by: ME }] },
    serverShells: o.bare ? null : { all: () => [{ id: 'sh_1', owner: ME, ptyId: 'shell-1', title: 'repo' }], endEvery: () => 0 },
    lsp: o.bare ? null : { status: () => [{ pid: 501 }, {}, { pid: 502 }] }
  })
  return { inputs, starters }
}
const rowsOf = async (r: ReturnType<typeof rig>) => overviewRows({ ...(await r.inputs()), caller: { clientId: ME, permission: 'full-control' } })

describe('what the Host\u2019s registries say now, gathered for the overview', () => {
  it('lists the registries\u2019 sessions and the agent conversations, each with when it started and its process', async () => {
    const r = await rowsOf(rig())
    expect(r.rows.filter((x) => x.kind === 'session').map((x) => [x.id, x.startedAt, x.roots])).toEqual([
      ['acp_old', T(-90), [902]],
      ['s1', T(1), [101]],
      ['chat1', T(2), [102]],
      ['acp_1', T(3), [901]],
      ['agt_1', T(5), [103]]
    ])
  })

  it('an agent conversation older than this Host says nothing of where it was started, whenever its agent was started again', async () => {
    const by = Object.fromEntries((await rowsOf(rig())).rows.map((x) => [x.id, x.by]))
    expect(by.acp_old).toBeNull()
    expect(by.acp_1).toBe('runtime')
  })

  // Final review M5: the mark is taken before the list is asked for
  it('a session noted while the list was being read keeps its note', async () => {
    const r = rig({ whileListing: (starters) => starters.note('made-meanwhile', ME) })
    r.starters.note('ended', 'pairing-BBB')
    await r.inputs()
    expect(r.starters.of('made-meanwhile')).toBe(ME)
    expect(r.starters.of('ended')).toBeUndefined()
  })

  it('reads each session\u2019s note, and settles the notes against the sessions that are live', async () => {
    const r = rig()
    r.starters.note('s1', ME)
    r.starters.note('ended', 'pairing-BBB')
    const rows = (await rowsOf(r)).rows
    expect(rows.find((x) => x.id === 's1')?.by).toBe('you')
    expect(r.starters.of('ended')).toBeUndefined()
    expect(r.starters.of('s1')).toBe(ME)
  })

  it('a chat the Host itself holds can be ended, and one it does not hold is the app\u2019s', async () => {
    expect((await rowsOf(rig())).rows.find((x) => x.id === 'chat1')).toMatchObject({ stop: 'sessions-stop' })
    const app = (await rowsOf(rig({ noChats: true }))).rows.find((x) => x.id === 'chat1')
    expect(app).toMatchObject({ stop: null, held: 'app' })
  })

  it('carries the server runs, every owner\u2019s terminals with when each opened, and the language servers\u2019 processes', async () => {
    const r = await rowsOf(rig())
    expect(r.rows.filter((x) => x.kind !== 'session').map((x) => [x.kind, x.id, x.startedAt, x.roots])).toEqual([
      ['run', 'run_1', T(6), []],
      ['terminal', 'sh_1', T(4), [104]]
    ])
    expect(r.ownRoots).toEqual([501, 502])
  })

  it('a Host built without those parts answers with what it has', async () => {
    const r = await rowsOf(rig({ bare: true }))
    expect(r.rows.map((x) => x.id)).toEqual(['s1', 'chat1', 'agt_1'])
    expect(r.counts).toEqual({ jobs: 0, sessions: 3, held: 1, runs: 0, terminals: 0 })
    expect(r.ownRoots).toEqual([])
  })
})

describe('the checks as the Host itself judges them (remote status design \u00a77.4)', () => {
  const TOOLS = { claude: '/usr/bin/claude', codex: '/usr/bin/codex', git: '/usr/bin/git' }
  const probe = (over: Partial<LocalProbe> = {}): LocalProbe => ({
    platform: 'linux',
    install: { kind: 'host-package', version: '1.5.12', node: '24.15.0', arch: 'x64' },
    terminal: { ok: true },
    settings: { state: 'ok', summary: { permissionMode: 'ask', jobContinuity: true, dispatchGate: 'migrated' } },
    accounts: { state: 'ok', list: [{ id: 'a1', provider: 'claude', dir: '/home/u/.claude', exists: true, mode: 0o700 }] },
    service: { state: 'ok', installed: true, enabled: true, active: true, linger: true },
    sandbox: { missing: [], usernsRestricted: false },
    shellTools: TOOLS,
    unitTools: TOOLS,
    localDisk: { free: 1 * GIB, total: 10 * GIB },
    shellFfprobe: false,
    signIns: { checked: 1, out: [] },
    ...over
  })
  type Deps = Parameters<typeof hostChecks>[0]
  const checks = (
    o: { probe?: Partial<LocalProbe>; running?: string; disk?: { free: number; total: number } | null; ffprobe?: boolean; remote?: Deps['remote']; memory?: Deps['memory']; leftover?: Deps['leftover']; gateway?: Deps['gateway']; reads?: number } = {}
  ) =>
    hostChecks({
      probe: async () => probe(o.probe),
      runningVersion: o.running ?? '1.5.12',
      disk: async () => (o.disk === undefined ? { free: 56 * GIB, total: 512 * GIB } : o.disk),
      ffprobe: async () => o.ffprobe ?? true,
      ...(o.remote ? { remote: o.remote } : {}),
      ...(o.memory ? { memory: o.memory } : {}),
      ...(o.leftover ? { leftover: o.leftover } : {}),
      ...(o.gateway ? { gateway: o.gateway } : {})
    })(o.reads)

  // Remote short resources design §5.10
  describe('on a computer used as a remote', () => {
    const LIMITS = { jobWorkers: 6, freeDiskGb: 5, freeMemoryPercent: 5 }
    const short = {
      disk: { free: 3 * GIB, total: 512 * GIB },
      remote: async () => ({ limits: LIMITS }),
      memory: async () => ({ total: 32 * GIB, available: 1 * GIB }),
      leftover: async () => ['/w/a', '/w/b']
    }

    it('an asker that reads them is sent the memory and the left-behind worktrees, judged by the limits', async () => {
      const got = await checks({ ...short, reads: 2 })
      expect(got.map((c) => c.id)).toEqual(['terminal', 'settings', 'accounts', 'agents', 'service', 'sandbox', 'version', 'disk', 'memory', 'worktrees', 'media'])
      expect(got.find((c) => c.id === 'disk')).toEqual({ id: 'disk', status: 'fail', code: 'disk.holding', params: { free: 3 } })
      expect(got.find((c) => c.id === 'memory')).toEqual({ id: 'memory', status: 'fail', code: 'memory.holding', params: { used: 31, total: 32 } })
      expect(got.find((c) => c.id === 'worktrees')).toEqual({ id: 'worktrees', status: 'warn', code: 'worktrees.leftover', params: { n: 2, paths: '/w/a\n/w/b' } })
    })

    it('an asker that did not say is sent neither, and the disk still says it holds', async () => {
      for (const reads of [undefined, 1]) {
        const got = await checks({ ...short, ...(reads !== undefined ? { reads } : {}) })
        expect(got.map((c) => c.id)).toEqual(['terminal', 'settings', 'accounts', 'agents', 'service', 'sandbox', 'version', 'disk', 'media'])
        expect(got.find((c) => c.id === 'disk')).toMatchObject({ code: 'disk.holding' })
      }
    })

    it('with Remote off nothing holds, and a read that fails costs its own check only', async () => {
      const off = await checks({ ...short, remote: async () => null, reads: 2 })
      expect(off.find((c) => c.id === 'disk')).toMatchObject({ code: 'disk.critical' })
      expect(off.find((c) => c.id === 'memory')).toEqual({ id: 'memory', status: 'ok' })
      const broken = await checks({
        remote: async () => Promise.reject(new Error('EIO')),
        memory: async () => Promise.reject(new Error('EIO')),
        leftover: async () => Promise.reject(new Error('EIO')),
        reads: 2
      })
      expect(broken.find((c) => c.id === 'memory')).toEqual({ id: 'memory', status: 'skipped' })
      expect(broken.find((c) => c.id === 'worktrees')).toEqual({ id: 'worktrees', status: 'ok' })
      expect(broken.find((c) => c.id === 'disk')).toEqual({ id: 'disk', status: 'ok' })
    })

    it('a Host built without those parts skips the memory and finds no worktree left', async () => {
      const got = await checks({ reads: 2 })
      expect(got.find((c) => c.id === 'memory')).toEqual({ id: 'memory', status: 'skipped' })
      expect(got.find((c) => c.id === 'worktrees')).toEqual({ id: 'worktrees', status: 'ok' })
    })
  })

  // Remote logs and diagnosis design §5.9
  it("an asker that reads them is sent who is signed out, and a port another program holds, by the Gateway's own state", async () => {
    const got = await checks({ probe: { signIns: { checked: 2, out: [{ id: 'a1', label: '회사' }] } }, gateway: () => ({ state: 'failed', code: 'BIND_IN_USE', message: 'in use', listen: '127.0.0.1', port: 47831 }), reads: 3 })
    expect(got.find((c) => c.id === 'login')).toEqual({ id: 'login', status: 'warn', code: 'login.none', params: { ids: '회사' } })
    expect(got.find((c) => c.id === 'port')).toEqual({ id: 'port', status: 'warn', code: 'port.inUse', params: { port: 47831 } })
    const of = async (gateway: Deps['gateway']) => (await checks({ ...(gateway ? { gateway } : {}), reads: 3 })).find((c) => c.id === 'port')
    expect(await of(() => ({ state: 'ready', listen: '127.0.0.1', port: 47831, fingerprint: 'f' }))).toEqual({ id: 'port', status: 'ok' })
    expect(await of(() => ({ state: 'failed', code: 'BIND_DENIED', message: 'x', listen: '127.0.0.1', port: 80 }))).toEqual({ id: 'port', status: 'ok' })
    for (const g of [() => ({ state: 'disabled' as const }), undefined]) expect(await of(g)).toEqual({ id: 'port', status: 'skipped' })
    expect((await checks({ reads: 2 })).map((c) => c.id)).not.toContain('login')
  })

  it('sends every check but the desk, with no sentence', async () => {
    const got = await checks()
    expect(got.map((c) => c.id)).toEqual(['terminal', 'settings', 'accounts', 'agents', 'service', 'sandbox', 'version', 'disk', 'media'])
    expect(got.every((c) => c.status === 'ok')).toBe(true)
    for (const c of got) expect(c).not.toHaveProperty('message')
  })

  it('judges the disk and ffprobe by what the Host itself reads, not by the profile folder or the shell', async () => {
    const got = await checks({ disk: { free: 3 * GIB, total: 512 * GIB }, ffprobe: false })
    expect(got.find((c) => c.id === 'disk')).toEqual({ id: 'disk', status: 'fail', code: 'disk.critical', params: { free: 3 } })
    expect(got.find((c) => c.id === 'media')).toEqual({ id: 'media', status: 'warn', code: 'media.noFfprobe' })
    expect((await checks({ disk: null })).find((c) => c.id === 'disk')).toEqual({ id: 'disk', status: 'skipped' })
  })

  it('judges the version only for a Host package, where the installed one is read from disk', async () => {
    const replaced = await checks({ running: '1.5.11' })
    expect(replaced.find((c) => c.id === 'version')).toEqual({ id: 'version', status: 'warn', code: 'version.mismatch', params: { running: '1.5.11', installed: '1.5.12' } })
    const app = await checks({ probe: { install: { kind: 'app', version: '1.5.12', node: '24.15.0', arch: 'x64' } }, running: '1.5.11' })
    expect(app.find((c) => c.id === 'version')).toEqual({ id: 'version', status: 'skipped' })
  })

  it('judges the agents by the unit\u2019s PATH when the unit is installed, and by its own otherwise', async () => {
    const noCodex = { ...TOOLS, codex: null }
    const accounts: LocalProbe['accounts'] = { state: 'ok', list: [{ id: 'a2', provider: 'codex', dir: '/home/u/.codex', exists: true, mode: 0o700 }] }
    const unit = await checks({ probe: { accounts, shellTools: noCodex, unitTools: noCodex } })
    expect(unit.find((c) => c.id === 'agents')).toEqual({ id: 'agents', status: 'warn', code: 'agents.absent', params: { tools: 'codex' } })
    const own = await checks({ probe: { accounts, shellTools: noCodex, unitTools: null } })
    expect(own.find((c) => c.id === 'agents')).toEqual({ id: 'agents', status: 'warn', code: 'agents.absent', params: { tools: 'codex' } })
    const fine = await checks({ probe: { accounts, shellTools: TOOLS, unitTools: null } })
    expect(fine.find((c) => c.id === 'agents')).toEqual({ id: 'agents', status: 'ok' })
  })
})

describe('stop-all over the Host’s own parts (remote status design §7.9)', () => {
  const task = (id: string, runId: string): Task => ({ id, runId, title: id, spec: '', deps: [], status: 'dispatched', consecutiveFailures: 0, createdAt: HOST_STARTED, updatedAt: HOST_STARTED })
  const dispatch = (id: string, taskId: string, sessionId: string): Dispatch => ({ id, taskId, sessionId, startedAt: HOST_STARTED, provider: 'claude', accountId: 'acc', cwd: '/work/p', specPath: '', workerState: 'ready', retained: false })
  const state = () => {
    const s = stateFromLegacy({
      runs: [
        { id: 'r1', objective: 'one', cwd: '/work/p', createdAt: HOST_STARTED },
        { id: 'r2', objective: 'two', cwd: '/work/p', createdAt: HOST_STARTED },
        { id: 'r3', objective: 'three', cwd: '/work/p', createdAt: HOST_STARTED }
      ],
      tasks: [task('t1', 'r1'), task('t2', 'r2'), { ...task('t3', 'r3'), status: 'completed' }],
      dispatches: [dispatch('d1', 't1', 'w1'), dispatch('d2', 't2', 'w2')]
    })
    return { ...s, runs: s.runs.map((r) => (r.id === 'r2' ? { ...r, coordinatorSessionId: 'coord2' } : r)) }
  }
  const rig = (o: { alive?: Set<string>; chats?: Set<string> } = {}) => {
    const alive = o.alive ?? new Set(['w1', 'w2', 'coord2', 'loose', 'chat-app', 'chat-host'])
    const calls: string[] = []
    const d = stopAllOver({
      state,
      hostStop: async (id) => (calls.push(`run:${id}`), { status: 200, body: {} }),
      sessions: async () => [
        session({ id: 'w1', ptyId: 'p1', alive: alive.has('w1') }),
        session({ id: 'w2', ptyId: 'p2', alive: alive.has('w2') }),
        session({ id: 'coord2', ptyId: 'p3', alive: alive.has('coord2') }),
        session({ id: 'loose', ptyId: 'p4', alive: alive.has('loose') }),
        session({ id: 'chat-app', kind: 'chat', procId: 'c1', alive: alive.has('chat-app') }),
        session({ id: 'chat-host', kind: 'chat', procId: 'c2', alive: alive.has('chat-host') }),
        session({ id: 'dead', ptyId: 'p9', alive: false })
      ],
      chatHeldByHost: (id) => (o.chats ?? new Set(['chat-host'])).has(id),
      stopSession: async (id) => {
        calls.push(`session:${id}`)
        if (id === 'loose') {
          alive.delete('loose')
          return { status: 200 }
        }
        return { status: 409 }
      },
      serverRuns: { live: () => [{ runId: 'run_1', ptyId: 'x', configName: 'dev', startedAt: 1, by: ME }], stop: (id) => (calls.push(`console:${id}`), true) },
      serverShells: { all: () => [], endEvery: () => (calls.push('shells'), 2) },
      sleep: async () => {}
    })
    return { d, calls, alive }
  }

  it('the running runs are the ones the overview lists, and each is stopped over a hold', async () => {
    const r = rig()
    expect(r.d.runningRunIds()).toEqual(['r1', 'r2'])
    await r.d.stopRun('r1')
    expect(r.calls).toEqual(['run:r1'])
  })

  it('the sessions to end are the live ones outside the runs that were left, each marked when the machine’s own app holds it', async () => {
    const r = rig()
    expect(await r.d.sessionsOutside([])).toEqual([
      { id: 'w1', heldByApp: false },
      { id: 'w2', heldByApp: false },
      { id: 'coord2', heldByApp: false },
      { id: 'loose', heldByApp: false },
      { id: 'chat-app', heldByApp: true },
      { id: 'chat-host', heldByApp: false }
    ])
    expect((await r.d.sessionsOutside(['r2'])).map((x) => x.id)).toEqual(['w1', 'loose', 'chat-app', 'chat-host'])
    expect((await r.d.sessionsOutside(['r1', 'r2'])).map((x) => x.id)).toEqual(['loose', 'chat-app', 'chat-host'])
  })

  it('a session that refuses because it has ended meanwhile reads as gone, and one that refuses while live as refused', async () => {
    const r = rig()
    expect(await r.d.stopSession('loose')).toEqual({ status: 200 })
    expect(await r.d.stopSession('w1')).toEqual({ status: 409 })
    r.alive.delete('w2')
    expect(await r.d.stopSession('w2')).toEqual({ status: 404 })
  })

  it('server runs and terminals go through their own services, and a Host without them has none', async () => {
    const r = rig()
    expect(r.d.serverRunIds()).toEqual(['run_1'])
    expect(r.d.stopServerRun('run_1')).toBe(true)
    expect(r.d.endEveryShell()).toBe(2)
    const bare = stopAllOver({ state, hostStop: async () => ({ status: 200, body: {} }), sessions: async () => [], chatHeldByHost: () => false, stopSession: async () => ({ status: 200 }), serverRuns: null, serverShells: null, sleep: async () => {} })
    expect([bare.serverRunIds(), bare.stopServerRun('x'), bare.endEveryShell()]).toEqual([[], false, 0])
  })
})
