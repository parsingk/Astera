import { describe, expect, it } from 'vitest'
import { byOf, overviewRows, type OverviewCaller } from './rows'
import { OVERVIEW_ROWS_MAX, SESSION_BY_HERE, SESSION_BY_NOBODY } from '../../core/remote/overview'
import type { HostSession } from '../../core/orchestration/command'
import type { OrchState } from '../../core/orchestration/state'
import type { Dispatch, Task } from '../../core/orchestration/types'
import { stateFromLegacy } from '../../core/orchestration/legacyState'
import type { PtyEntry } from '../../core/host/protocol'
import type { ServerRunLive } from '../runs/serverRuns'
import type { ServerShellHeld } from '../../core/remote/serverShells'

const ME = 'pairing-AAA'
const THEM = 'pairing-BBB'
const full: OverviewCaller = { clientId: ME, permission: 'full-control' }
const readOnly: OverviewCaller = { clientId: ME, permission: 'read-only' }
const HOST_STARTED = Date.parse('2026-12-25T00:00:00.000Z')
const T = (minute: number): number => HOST_STARTED + minute * 60_000

const task = (id: string, status: Task['status'], runId = 'r1'): Task => ({
  id,
  runId,
  title: `task ${id}`,
  spec: '',
  deps: [],
  status,
  consecutiveFailures: 0,
  createdAt: '2026-12-25T00:10:00.000Z',
  updatedAt: '2026-12-25T00:10:00.000Z'
})
const dispatch = (id: string, taskId: string, sessionId: string): Dispatch => ({
  id,
  taskId,
  sessionId,
  startedAt: '2026-12-25T00:11:00.000Z',
  provider: 'claude',
  accountId: 'acc',
  cwd: '/work/p',
  specPath: '',
  workerState: 'ready',
  retained: false
})
const jobState = (o: { tasks?: Task[]; dispatches?: Dispatch[]; run?: Record<string, unknown>; job?: Record<string, unknown>; objective?: string } = {}): OrchState => {
  const s = stateFromLegacy({
    runs: [{ id: 'r1', objective: o.objective ?? 'Ship the importer', cwd: '/work/p', createdAt: '2026-12-25T00:10:00.000Z' }],
    tasks: o.tasks ?? [task('t1', 'dispatched')],
    dispatches: o.dispatches ?? [dispatch('d1', 't1', 'sess-worker')]
  })
  return { ...s, runs: s.runs.map((r) => ({ ...r, ...o.run })), jobs: s.jobs.map((j) => ({ ...j, ...o.job })) }
}
const noJobs = (): OrchState => stateFromLegacy({})

const session = (over: Partial<HostSession> = {}): HostSession => ({ id: 's1', kind: 'terminal', title: 'fix the build', accountId: 'acc', cwd: '/work/p', alive: true, state: 'unknown', ptyId: 'pty-s1', ...over })
const pty = (id: string, pid: number, alive = true): PtyEntry => ({ id, pid, meta: null, alive })

type Input = Parameters<typeof overviewRows>[0]
const input = (over: Partial<Input> = {}): Input => ({
  state: noJobs(),
  sessions: [],
  ptys: [],
  procs: [],
  acpPid: () => null,
  startedAtOf: () => null,
  starterOf: () => undefined,
  hostStartedAt: HOST_STARTED,
  chatHeldByHost: () => true,
  runs: [],
  shells: [],
  shellOpenedAt: () => null,
  lspPids: [],
  caller: full,
  ...over
})

describe('who asked, as the caller sees it', () => {
  it('this machine reads as the remote itself to a paired computer, and as you to the machine itself', () => {
    expect(byOf(SESSION_BY_HERE, full)).toBe('runtime')
    expect(byOf(SESSION_BY_HERE, { clientId: null, permission: 'full-control' })).toBe('you')
  })

  it('the caller reads as you and any other pairing as another computer', () => {
    expect(byOf(ME, full)).toBe('you')
    expect(byOf(THEM, full)).toBe('other')
    expect(byOf(THEM, { clientId: null, permission: 'full-control' })).toBe('other')
  })

  it('nothing recorded is not known', () => {
    expect(byOf(undefined, full)).toBeNull()
    expect(byOf(null, full)).toBeNull()
    expect(byOf('', full)).toBeNull()
  })
})

describe('a job row', () => {
  // Remote update design §6: a restart always detaches it, which 끄기 and a change of version say
  it('counts the running Runs a coordinator leads, and says nothing of it where there is none', () => {
    const led = stateFromLegacy({})
    const now = '2026-12-26T00:00:00.000Z'
    const state = {
      ...led,
      jobs: [{ id: 'job_1', objective: 'o', cwd: '/p', createdAt: now, concurrency: 1, autoDispatch: true }],
      runs: [
        { id: 'run_1', jobId: 'job_1', ordinal: 0, createdAt: now, coordinatorSessionId: 'lead' },
        { id: 'run_2', jobId: 'job_1', ordinal: 1, createdAt: now, coordinatorSessionId: 'lead2', paused: true }
      ]
    } as unknown as typeof led
    expect(overviewRows(input({ state })).counts.coordinated).toBe(1)
    expect('coordinated' in overviewRows(input()).counts).toBe(false)
  })

  it('is one row for a running run, rooted at its coordinator and its open workers, and folds their sessions in', () => {
    const state = jobState({ run: { coordinatorSessionId: 'sess-coord' }, job: { createdBy: { kind: 'controller', clientId: ME, name: 'laptop' } } })
    const r = overviewRows(
      input({
        state,
        sessions: [session({ id: 'sess-coord', ptyId: 'pty-c' }), session({ id: 'sess-worker', ptyId: 'pty-w' })],
        ptys: [pty('pty-c', 500), pty('pty-w', 501)]
      })
    )
    expect(r.rows).toEqual([{ kind: 'job', id: 'r1', name: 'Ship the importer', by: 'you', startedAt: Date.parse('2026-12-25T00:10:00.000Z'), cpu: null, memory: null, stop: 'runs-stop', roots: [500, 501] }])
    expect(r.counts).toEqual({ jobs: 1, sessions: 0, held: 0, runs: 0, terminals: 0, coordinated: 1 })
  })

  it('says another computer or the remote itself started it, and nothing when its maker is not on record', () => {
    const by = (job: Record<string, unknown>) => overviewRows(input({ state: jobState({ job }) })).rows[0].by
    expect(by({ createdBy: { kind: 'controller', clientId: THEM, name: 'studio-mac' } })).toBe('other')
    expect(by({ createdBy: { here: true } })).toBe('runtime')
    expect(by({})).toBeNull()
  })

  it('is named by its ticket when it was made from one, on one line and not past 80 characters', () => {
    const named = (o: Parameters<typeof jobState>[0]) => overviewRows(input({ state: jobState(o) })).rows[0].name
    expect(named({ job: { source: { id: 'linear', itemId: 'ENG-1', label: 'ENG-1', title: 'Importer drops rows' } } })).toBe('Importer drops rows')
    expect(named({ objective: 'Line one\n  line two' })).toBe('Line one line two')
    const long = named({ objective: 'x'.repeat(300) })
    expect(long).toHaveLength(80)
    expect(long.endsWith('…')).toBe(true)
  })

  it('a paused run is no row, and its sessions stand as rows of their own', () => {
    const state = jobState({ run: { coordinatorSessionId: 'sess-coord', paused: true }, tasks: [task('t1', 'pending')], dispatches: [] })
    const r = overviewRows(input({ state, sessions: [session({ id: 'sess-coord', ptyId: 'pty-c' })], ptys: [pty('pty-c', 500)] }))
    expect(r.rows.map((x) => [x.kind, x.id])).toEqual([['session', 'sess-coord']])
    expect(r.counts.jobs).toBe(0)
  })
})

describe('a session row', () => {
  it('is a live session outside any run, rooted at its pty, with its start and who asked', () => {
    const r = overviewRows(
      input({
        sessions: [session()],
        ptys: [pty('pty-s1', 700)],
        startedAtOf: (s) => (s.id === 's1' ? T(5) : null),
        starterOf: (id) => (id === 's1' ? THEM : undefined)
      })
    )
    expect(r.rows).toEqual([{ kind: 'session', id: 's1', name: 'fix the build', by: 'other', startedAt: T(5), cpu: null, memory: null, stop: 'sessions-stop', roots: [700] }])
    expect(r.counts.sessions).toBe(1)
  })

  it('is named by the name a person gave it, else its own, else its agent, else its id', () => {
    const named = (over: Partial<HostSession>) => overviewRows(input({ sessions: [session(over)] })).rows[0].name
    expect(named({ customTitle: 'mine', title: 'own' })).toBe('mine')
    expect(named({ title: 'own' })).toBe('own')
    expect(named({ title: null, agent: { id: 'gemini', instanceId: 'ext_1', name: 'Gemini', adapter: 'acp' } })).toBe('Gemini')
    expect(named({ title: null })).toBe('s1')
  })

  it('an ended session is no row', () => {
    expect(overviewRows(input({ sessions: [session({ alive: false })] })).rows).toEqual([])
  })

  it('one an agent started says nothing of where, whenever it began', () => {
    const r = overviewRows(input({ sessions: [session()], startedAtOf: () => T(1), starterOf: () => SESSION_BY_NOBODY }))
    expect(r.rows[0].by).toBeNull()
  })

  it('a worker or coordinator of a run that is not running is its Job\u2019s maker\u2019s', () => {
    const state = jobState({ run: { coordinatorSessionId: 'sess-coord', paused: true }, tasks: [task('t1', 'pending')], dispatches: [], job: { createdBy: { kind: 'controller', clientId: THEM, name: 'studio-mac' } } })
    const r = overviewRows(input({ state, sessions: [session({ id: 'sess-coord' })], startedAtOf: () => T(1) }))
    expect(r.rows.map((x) => [x.kind, x.id, x.by])).toEqual([['session', 'sess-coord', 'other']])
    const ended = jobState({ tasks: [task('t1', 'completed')], dispatches: [{ ...dispatch('d1', 't1', 'sess-worker'), retained: true, outcome: 'succeeded', endedAt: '2026-12-25T00:20:00.000Z' }], job: { createdBy: { here: true } } })
    expect(overviewRows(input({ state: ended, sessions: [session({ id: 'sess-worker' })] })).rows.map((x) => [x.kind, x.id, x.by])).toEqual([['session', 'sess-worker', 'runtime']])
  })

  it('one nobody noted was started on the remote itself when it began after the Host did, and is not known when it began before', () => {
    const by = (startedAt: number | null) => overviewRows(input({ sessions: [session()], startedAtOf: () => startedAt })).rows[0].by
    expect(by(T(1))).toBe('runtime')
    expect(by(HOST_STARTED - 60_000)).toBeNull()
    expect(by(null)).toBeNull()
  })

  it('a chat is rooted at its line process, and an agent conversation at its agent', () => {
    const r = overviewRows(
      input({
        sessions: [session({ id: 'chat1', kind: 'chat', ptyId: undefined, procId: 'proc-1' }), session({ id: 'acp_1', kind: 'chat', ptyId: undefined })],
        procs: [pty('proc-1', 800)],
        acpPid: (id) => (id === 'acp_1' ? 900 : null)
      })
    )
    expect(r.rows.map((x) => [x.id, x.roots])).toEqual([['chat1', [800]], ['acp_1', [900]]])
  })

  it('a session whose process is gone has no roots', () => {
    expect(overviewRows(input({ sessions: [session()], ptys: [pty('pty-s1', 700, false)] })).rows[0].roots).toEqual([])
  })

  it('a chat the remote app holds cannot be ended from here, and is counted as held', () => {
    const r = overviewRows(input({ sessions: [session({ id: 'chat1', kind: 'chat', ptyId: undefined, procId: 'proc-1' })], procs: [pty('proc-1', 800)], chatHeldByHost: () => false }))
    expect(r.rows[0]).toMatchObject({ id: 'chat1', stop: null, held: 'app' })
    expect(r.counts).toMatchObject({ sessions: 1, held: 1 })
  })

  it('an agent conversation is the Host\u2019s to end whatever the chat holder says', () => {
    const r = overviewRows(input({ sessions: [session({ id: 'acp_1', kind: 'chat', ptyId: undefined })], chatHeldByHost: () => false }))
    expect(r.rows[0].stop).toBe('sessions-stop')
    expect(r.rows[0].held).toBeUndefined()
  })
})

describe('a run row and a terminal row', () => {
  const run: ServerRunLive = { runId: 'run_1', ptyId: 'pty-run', configName: 'dev', startedAt: T(2), by: ME }
  const shell = (over: Partial<ServerShellHeld> = {}): ServerShellHeld => ({ id: 'sh_1', owner: ME, ptyId: 'shell-1', title: 'repo', ...over })

  it('a server run is named by its configuration and ended as a console is', () => {
    const r = overviewRows(input({ runs: [run], ptys: [pty('pty-run', 1000)] }))
    expect(r.rows).toEqual([{ kind: 'run', id: 'run_1', name: 'dev', by: 'you', startedAt: T(2), cpu: null, memory: null, stop: 'consoles-stop', roots: [1000] }])
    expect(r.counts.runs).toBe(1)
  })

  it('a run with no starter on record is not known', () => {
    expect(overviewRows(input({ runs: [{ ...run, by: '' }] })).rows[0].by).toBeNull()
  })

  it('the caller\u2019s own terminal can be closed, and another owner\u2019s is shown without a way to close it', () => {
    const r = overviewRows(
      input({
        shells: [shell(), shell({ id: 'sh_2', owner: THEM, ptyId: 'shell-2', title: 'api' })],
        ptys: [pty('shell-1', 1100), pty('shell-2', 1101)],
        shellOpenedAt: (ptyId) => (ptyId === 'shell-1' ? T(3) : T(4))
      })
    )
    expect(r.rows).toEqual([
      { kind: 'terminal', id: 'sh_1', name: 'repo', by: 'you', startedAt: T(3), cpu: null, memory: null, stop: 'terminals-close', roots: [1100] },
      { kind: 'terminal', id: 'sh_2', name: 'api', by: 'other', startedAt: T(4), cpu: null, memory: null, stop: null, roots: [1101] }
    ])
    expect(r.counts.terminals).toBe(2)
  })
})

describe('what a read-only pairing is told', () => {
  it('no way to end anything, no terminal, and no terminal count', () => {
    const state = jobState()
    const r = overviewRows(
      input({
        state,
        sessions: [session()],
        runs: [{ runId: 'run_1', ptyId: 'pty-run', configName: 'dev', startedAt: T(2), by: THEM }],
        shells: [{ id: 'sh_1', owner: ME, ptyId: 'shell-1', title: 'repo' }],
        caller: readOnly
      })
    )
    expect(r.rows.map((x) => x.kind)).toEqual(['job', 'session', 'run'])
    expect(r.rows.every((x) => x.stop === null)).toBe(true)
    expect(r.counts).toEqual({ jobs: 1, sessions: 1, held: 0, runs: 1, terminals: null })
  })
})

describe('the whole list', () => {
  it('goes job, session, run, terminal, and inside a kind oldest first with an unknown start last', () => {
    const starts: Record<string, number | null> = { a: T(9), b: T(1), c: null }
    const r = overviewRows(
      input({
        state: jobState(),
        sessions: [session({ id: 'a' }), session({ id: 'b' }), session({ id: 'c' })],
        startedAtOf: (s) => starts[s.id] ?? null,
        runs: [{ runId: 'run_1', ptyId: 'p', configName: 'dev', startedAt: T(2), by: ME }],
        shells: [{ id: 'sh_1', owner: ME, ptyId: 'shell-1', title: 'repo' }]
      })
    )
    expect(r.rows.map((x) => x.id)).toEqual(['r1', 'b', 'a', 'c', 'run_1', 'sh_1'])
  })

  it('rows past 200 are counted, not listed, and the counts stay whole', () => {
    const sessions = Array.from({ length: 250 }, (_, i) => session({ id: `s${i}` }))
    const r = overviewRows(input({ sessions, shells: [{ id: 'sh_1', owner: ME, ptyId: 'shell-1', title: 'repo' }] }))
    expect(r.rows).toHaveLength(OVERVIEW_ROWS_MAX)
    expect(r.more).toBe(51)
    expect(r.counts).toMatchObject({ sessions: 250, terminals: 1 })
  })

  it('gives the language servers as the Host\u2019s own roots', () => {
    expect(overviewRows(input({ lspPids: [41, 42] })).ownRoots).toEqual([41, 42])
  })

  it('carries no pairing id in anything it answers', () => {
    const state = jobState({ job: { createdBy: { kind: 'controller', clientId: THEM, name: 'studio-mac' } } })
    const r = overviewRows(
      input({
        state,
        sessions: [session()],
        starterOf: () => THEM,
        runs: [{ runId: 'run_1', ptyId: 'p', configName: 'dev', startedAt: T(2), by: THEM }],
        shells: [{ id: 'sh_1', owner: THEM, ptyId: 'shell-1', title: 'repo' }, { id: 'sh_2', owner: ME, ptyId: 'shell-2', title: 'api' }]
      })
    )
    const said = JSON.stringify(r)
    expect(said).not.toContain(THEM)
    expect(said).not.toContain(ME)
    expect(said).not.toContain('studio-mac')
    expect(said).not.toContain('/work/p')
  })
})
