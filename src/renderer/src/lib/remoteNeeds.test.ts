// What of a paired Runtime needs a person (IDE-04), out of what its Jobs view, Runs and sessions answer
import { describe, expect, it, vi } from 'vitest'
import type { JobRow, JobTask, OrchSnapshot } from '../../../core/types'
import { readRemoteNeeds, type RemoteNeedsApi } from './remoteNeeds'

const rt = { id: 'rt', name: 'mac-mini' }
const task = (id: string, over: Partial<JobTask> = {}): JobTask => ({ id, title: `task ${id}`, status: 'dispatched', openGates: 0, ...over }) as JobTask
const row = (id: string, over: Partial<JobRow> = {}): JobRow => ({ id, foldedRunId: `run_${id}`, objective: `job ${id}`, outcome: 'running', done: 0, total: 1, eventCount: 0, sharesProjectFolder: false, tasks: [], ...over }) as JobRow
const snap = (runs: JobRow[], over: Partial<OrchSnapshot> = {}): OrchSnapshot => ({ runs, projectFolderBusy: false, runtime: { runtimeId: 'rt', offline: false, stale: false, version: 1 }, ...over })

const api = (o: { snapshots?: Record<string, OrchSnapshot>; runs?: unknown; questions?: unknown; sessions?: unknown; tasks?: unknown; facts?: Record<string, unknown>; projects?: null }) => {
  const calls: string[] = []
  const a: RemoteNeedsApi = {
    projects: async () => (o.projects === null ? null : [{ id: 'prj', name: 'search', path: '/srv/search' }, { id: 'unregistered', name: null, path: null }]),
    jobs: async (_r, p) => (calls.push(`jobs ${p}`), o.snapshots?.[p] ?? snap([])),
    call: async (_r, cmd, args) => {
      calls.push(typeof args.run === 'string' ? `${cmd} ${args.run}` : cmd)
      const body = { 'runs-list': o.runs ?? [{ id: 'run_any' }], 'questions-list': o.questions ?? [], 'sessions-list': o.sessions ?? [], 'tasks-list': o.tasks ?? [] }[cmd]
      return { status: 200, body }
    },
    facts: async (_r, id) => (calls.push(`facts ${id}`), { status: 200, body: o.facts?.[id] ?? null }),
    unregistered: 'other folders'
  }
  return { a, calls }
}

describe('readRemoteNeeds', () => {
  it("lists a Job's question, its worker at a prompt and its limits as the Jobs view has them", async () => {
    const { a } = api({
      snapshots: {
        prj: snap([
          row('1', { tasks: [task('a', { gate: { id: 'g1', question: 'Which order?' } })] }),
          row('2', { tasks: [task('b', { sessionId: 's2', needsPerson: { kind: 'permission' } }), task('c')], total: 2 }),
          row('3', { tasks: [task('d', { sessionId: 's3', waiting: { accountId: 'x', reason: 'waiting', resetsAt: '2027-01-02T12:00:00.000Z' } }), task('e', { waiting: { accountId: 'x', reason: 'switching' } })] }),
          row('4', { tasks: [task('f', { permissionAsk: { id: 'm1', question: 'Copilot asks to run npm test' } })] })
        ])
      },
      questions: [{ id: 'g1', createdAt: '2027-01-02T10:00:00.000Z' }]
    })
    const project = { path: 'prj', name: 'search' }
    expect(await readRemoteNeeds(rt, a)).toEqual([
      { key: 'rt|question:g1', kind: 'waiting', title: 'job 1', project, open: { runId: 'run_1' }, runtime: rt, ask: 'question', detail: 'Which order?', at: Date.parse('2027-01-02T10:00:00.000Z') },
      { key: 'rt|session:s2', kind: 'waiting', title: 'job 2', project, open: { runId: 'run_2' }, runtime: rt, ask: 'permission', detail: 'task b' },
      { key: 'rt|limit:run_3', kind: 'limit', title: 'job 3', project, open: { runId: 'run_3' }, runtime: rt, resetsAt: Date.parse('2027-01-02T12:00:00.000Z') },
      { key: 'rt|question:m1', kind: 'waiting', title: 'job 4', project, open: { runId: 'run_4' }, runtime: rt, ask: 'permission', detail: 'Copilot asks to run npm test' }
    ])
  })

  it("says how each Job's newest Run ended, and when, by the Runtime's own record", async () => {
    const { a } = api({
      snapshots: {
        prj: snap([
          row('1', { outcome: 'completed', tasks: [task('a', { status: 'completed', checks: [{ configId: 'c', name: 'unit', status: 'passed' }, { configId: 'd', name: 'lint', status: 'not-run', skipped: true }] as JobTask['checks'] })] }),
          row('2', { foldedRunId: undefined, children: [row('k2', { foldedRunId: undefined, outcome: 'failed', tasks: [task('b', { status: 'failed' })] }), row('k1', { foldedRunId: undefined, outcome: 'completed', tasks: [task('c', { gate: { id: 'g9', question: 'old' } })] })] }),
          row('3', { foldedRunId: undefined }),
          row('4', { foldedRunId: undefined, pendingStart: true, outcome: 'completed' })
        ])
      },
      runs: [{ id: 'run_1', endedAt: '2027-01-02T10:00:00.000Z' }, { id: 'k2', endedAt: '2027-01-02T11:00:00.000Z' }]
    })
    expect((await readRemoteNeeds(rt, a))!.map(({ key, kind, at, checks, detail }) => ({ key, kind, at, checks, detail }))).toEqual([
      { key: 'rt|run:run_1', kind: 'done', at: Date.parse('2027-01-02T10:00:00.000Z'), checks: { passed: 1, total: 1, failed: [] }, detail: undefined },
      { key: 'rt|question:g9', kind: 'waiting', at: undefined, checks: undefined, detail: 'old' },
      { key: 'rt|run:k2', kind: 'failed', at: Date.parse('2027-01-02T11:00:00.000Z'), checks: undefined, detail: 'task b' }
    ])
  })

  it('says a Run failed where a Task did and nothing tries it again, by when the Task did', async () => {
    const broke = [task('a', { status: 'completed' }), task('b', { status: 'failed' }), task('c', { status: 'pending' })]
    const { a, calls } = api({
      snapshots: { prj: snap([row('1', { tasks: broke }), row('2', { tasks: broke }), row('3', { tasks: broke }), row('4', { tasks: [...broke, task('d')] }), row('5', { tasks: [task('e', { status: 'pending' })] })]) },
      runs: [{ id: 'run_1' }, { id: 'run_2', coordinatorSessionId: 's_c' }, { id: 'run_3', paused: true }, { id: 'run_4' }, { id: 'run_5' }],
      tasks: [{ id: 'a', status: 'completed', updatedAt: '2027-01-02T12:00:00.000Z' }, { id: 'b', status: 'failed', updatedAt: '2027-01-02T11:00:00.000Z' }]
    })
    expect(await readRemoteNeeds(rt, a)).toEqual([
      { key: 'rt|run:run_1', kind: 'failed', title: 'job 1', project: { path: 'prj', name: 'search' }, open: { runId: 'run_1' }, runtime: rt, at: Date.parse('2027-01-02T11:00:00.000Z'), detail: 'task b' }
    ])
    expect(calls.filter((c) => c.startsWith('tasks-list'))).toEqual(['tasks-list run_1'])
  })

  it('leaves it to a session outside that drives the Run, for as long as the Runtime has that one', async () => {
    const broke = [task('b', { status: 'failed' })]
    const { a } = api({
      snapshots: { prj: snap([row('1', { tasks: broke }), row('2', { tasks: broke })]) },
      runs: [{ id: 'run_1', externalCoordinatorSessionId: 's_lives' }, { id: 'run_2', externalCoordinatorSessionId: 's_gone' }],
      sessions: [{ id: 's_lives', kind: 'terminal', alive: true, state: 'working', cwd: '/srv/search' }, { id: 's_gone', kind: 'terminal', alive: false, state: 'unknown', cwd: '/srv/search' }]
    })
    expect((await readRemoteNeeds(rt, a))!.map((n) => n.key)).toEqual(['rt|run:run_2'])
  })

  // The list says `unknown` of every chat: its status is in its protocol, which the facts read
  it('lists a chat session whose card waits', async () => {
    const s = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: 'chat', title: `t ${id}`, accountId: 'a', cwd: '/srv/search', alive: true, state: 'unknown', provider: 'claude', ...over })
    const { a, calls } = api({
      sessions: [s('c1'), s('c2', { provider: 'codex' }), s('c3'), s('c4', { alive: false }), s('acp_5', { lifecycle: 'running', provider: undefined }), s('t6', { kind: 'terminal' })],
      facts: { c1: { status: 'waiting', prompt: 'permission' }, c2: { status: 'waiting', prompt: 'question' }, c3: { status: 'working', prompt: null } }
    })
    expect((await readRemoteNeeds(rt, a))!.map((n) => [n.key, n.ask])).toEqual([['rt|session:c1', 'permission'], ['rt|session:c2', 'question']])
    expect(calls.filter((c) => c.startsWith('facts'))).toEqual(['facts c1', 'facts c2', 'facts c3'])
  })

  it('lists a session that asks, asking only of those that wait, and not one its Job speaks for', async () => {
    const s = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: 'terminal', title: `t ${id}`, accountId: 'a', cwd: '/srv/search/sub', alive: true, state: 'waiting', provider: 'claude', ...over })
    const { a, calls } = api({
      snapshots: { prj: snap([row('1', { tasks: [task('a', { sessionId: 's1', needsPerson: { kind: 'permission' } })] }), row('2', { placed: true, tasks: [task('b', { sessionId: 's2', needsPerson: { kind: 'permission' } })] })]) },
      sessions: [s('s1'), s('s2'), s('s3'), s('s4', { title: null, cwd: '/srv/other', provider: 'codex' }), s('s5', { state: 'working' }), s('s6', { alive: false }), s('acp_7', { kind: 'chat', provider: undefined, lifecycle: 'awaitingApproval', agent: { name: 'Copilot' } }), s('s8')],
      facts: { s3: { prompt: 'question' }, s4: { prompt: 'permission' }, s8: { prompt: null } }
    })
    const got = (await readRemoteNeeds(rt, a))!
    expect(got.filter((n) => 'sessionId' in n.open)).toEqual([
      { key: 'rt|session:s3', kind: 'waiting', title: 't s3', project: { path: 'prj', name: 'search' }, open: { sessionId: 's3' }, runtime: rt, agent: { id: 'claude', name: 'Claude' }, ask: 'question' },
      { key: 'rt|session:s4', kind: 'waiting', title: 'other', project: { path: '/srv/other', name: 'other' }, open: { sessionId: 's4' }, runtime: rt, agent: { id: 'codex', name: 'Codex' }, ask: 'permission' },
      { key: 'rt|session:acp_7', kind: 'waiting', title: 't acp_7', project: { path: 'prj', name: 'search' }, open: { sessionId: 'acp_7' }, runtime: rt, agent: { name: 'Copilot' }, ask: 'permission' }
    ])
    // The Job another computer handed over is that computer's line
    expect(got.map((n) => n.key)).not.toContain('rt|session:s2')
    expect(calls.filter((c) => c.startsWith('facts'))).toEqual(['facts s3', 'facts s4', 'facts s8'])
  })

  it('asks for no Jobs where nothing has run', async () => {
    const { a, calls } = api({ runs: [] })
    expect(await readRemoteNeeds(rt, a)).toEqual([])
    expect(calls).toEqual(['runs-list', 'questions-list', 'sessions-list'])
  })

  it('is no answer, never an empty one, where the Runtime does not answer', async () => {
    expect(await readRemoteNeeds(rt, api({ projects: null }).a)).toBeNull()
    const { a } = api({ snapshots: { prj: snap([], { runtime: { runtimeId: 'rt', offline: true, stale: true, version: 1 } }) } })
    expect(await readRemoteNeeds(rt, a)).toBeNull()
    for (const cmd of ['runs-list', 'sessions-list', 'tasks-list']) {
      const b = api({ snapshots: { prj: snap([row('1', { tasks: [task('b', { status: 'failed' })] })]) }, runs: [{ id: 'run_1' }] }).a
      const call = b.call
      b.call = vi.fn(async (r, c, x) => (c === cmd ? { status: 503, body: null } : call(r, c, x)))
      expect(await readRemoteNeeds(rt, b), cmd).toBeNull()
    }
  })
})
