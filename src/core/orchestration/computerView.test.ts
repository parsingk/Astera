import { describe, expect, it } from 'vitest'
import type { JobTask } from '../types'
import { collaborationResultOf } from './collabResult'
import { canAnswerGate, nodeMetaOf } from './nodeMeta'
import { emptyState, type OrchState } from './state'
import { taskDetailOf } from './taskDetail'
import { timelineFor } from './timeline'
import type { Dispatch, Gate, Job, JobRun, PlacementEvidence, RemoteWork, Task } from './types'
import { snapshotFor } from './view'

const NOW = '2026-12-28T05:00:00.000Z'
const [T1, T2, T3, T4] = [1, 2, 3, 4].map((n) => `2026-12-28T05:0${n}:00.000Z`)
const PROJECT = '/p'
const BOX = 'rt_box'
const base = 'c'.repeat(40)
const head = 'd'.repeat(40)

const job = (over: Partial<Job> = {}): Job => ({
  id: 'job_1', objective: 'o', cwd: PROJECT, createdAt: NOW, concurrency: 2,
  computers: { here: true, remotes: [{ runtimeId: BOX, projectId: 'prj_9' }] }, ...over
})
const run: JobRun = { id: 'run_1', jobId: 'job_1', ordinal: 1, createdAt: NOW }
const task = (id: string, over: Partial<Task> = {}): Task => ({
  id, runId: 'run_1', title: id, spec: 's', deps: [], status: 'ready', accountIds: ['acc_1'], consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW, ...over
})
const placed = (id: string, over: Partial<Task> = {}): Task => {
  const { accountIds: _none, ...rest } = task(id, over)
  return { ...rest, placement: { runtimeId: BOX, provider: 'codex', accountIds: ['acc_9'], names: { [BOX]: 'build-box', acc_9: 'Work' }, by: 'agent' } }
}
const remote = (over: Partial<RemoteWork> = {}): RemoteWork => ({ key: `plc_${'1'.repeat(32)}`, runtimeId: BOX, computer: 'build-box', base, phase: 'placed', ...over })
const attempt = (id: string, taskId: string, over: Partial<Dispatch> = {}): Dispatch => ({
  id, taskId, accountId: 'acc_9', provider: 'codex', sessionId: `remote:${id}`, cwd: PROJECT, specPath: '', startedAt: NOW, workerState: 'ready', retained: false, ...over
})
const evidence: PlacementEvidence = {
  runtimeId: BOX, projectId: 'prj_9', jobId: 'job_9', runId: 'run_9', taskId: 'tsk_9', revision: 1, base, head, commits: 2, changedPaths: ['a.ts'],
  checks: [], review: { reviewer: 'Claude', verdict: 'accepted', blocking: 0, sameAgent: false }, startedAt: NOW, finishedAt: T2, limitations: ['nothing was pushed']
}
const stateOf = (over: Partial<OrchState>, j: Partial<Job> = {}): OrchState => ({ ...emptyState(), jobs: [job(j)], runs: [run], ...over })
const rowOf = (s: OrchState) => snapshotFor(s, PROJECT, (id) => !id.startsWith('remote:'), [], () => null, () => true).runs[0]
const only = (s: OrchState): JobTask => rowOf(s).tasks[0]
/** One Task on the build box, its attempt open with `r`. */
const open = (r: Partial<RemoteWork>, over: Partial<OrchState> = {}): JobTask =>
  only(stateOf({ tasks: [placed('t1', { status: 'dispatched' })], dispatches: [attempt('d1', 't1', { remote: remote(r) })], ...over }))

describe('which computer a Task of a Job runs on', () => {
  it('is on every Task of a Job that has others, and on none of a Job without', () => {
    const tasks = [placed('t1'), task('t2')]
    const row = rowOf(stateOf({ tasks }))
    expect(row.tasks.map((t) => t.computer)).toEqual([{ name: 'build-box', runtimeId: BOX, provider: 'codex', accounts: ['Work'] }, {}])
    expect(row.computers).toBe(2)
    const alone = rowOf(stateOf({ tasks: [task('t2')] }, { computers: undefined }))
    expect(alone.tasks[0]).not.toHaveProperty('computer')
    expect(alone).not.toHaveProperty('computers')
  })

  // For what is asked of the Job from a run's window (`computers list --job`)
  it('is chosen for the Job, which a row of one of its runs names', () => {
    const s = stateOf({ runs: [run, { ...run, id: 'run_2', ordinal: 2 }], tasks: [placed('t1')] })
    const row = rowOf(s)
    expect(row).not.toHaveProperty('jobId')
    expect(row.children?.map((c) => [c.id, c.jobId]).sort()).toEqual([['run_1', 'job_1'], ['run_2', 'job_1']])
  })

  it('says what its result is checked with there, by name', () => {
    const t = placed('t1')
    t.placement = { ...t.placement!, checkIds: ['chk_1', 'chk_2'], names: { ...t.placement!.names, chk_1: 'test' } }
    expect(only(stateOf({ tasks: [t] })).computer?.checks).toEqual(['test', 'chk_2'])
  })

  // What `tasks move` takes, less a Task that only waits its turn: that one is asked for from the command line
  it('can be started over elsewhere while its computer is lost, and once it stopped there', () => {
    const at = (status: Task['status'], d?: Partial<Dispatch>) =>
      only(stateOf({ tasks: [placed('t1', { status })], dispatches: d ? [attempt('d1', 't1', { remote: remote(), ...d })] : [] })).computer?.movable
    expect(at('dispatched', { remote: remote({ lostAt: T1 }) })).toBe(true)
    expect(at('blocked', { remote: remote({ lostAt: T1 }) })).toBe(true)
    expect(at('blocked', { endedAt: T1, closedBy: 'stop' })).toBe(true)
    // What the window's own stop leaves (`worker-stop`)
    expect(at('dispatched', { endedAt: T1, workerState: 'stopped', closedBy: 'stop' })).toBe(true)
    expect(at('failed', { endedAt: T1, outcome: 'failed' })).toBe(true)
    expect(at('dispatched', {})).toBeUndefined()
    expect(at('blocked', {})).toBeUndefined()
    expect(at('completed', { endedAt: T1, outcome: 'succeeded' })).toBeUndefined()
    expect(at('ready')).toBeUndefined()
  })

  it('can be started over elsewhere from this computer too, once it stopped here', () => {
    const at = (status: Task['status'], d?: Partial<Dispatch>, over: Partial<Task> = {}) => {
      const t = placed('t1', { status, ...over })
      delete t.placement
      return only(stateOf({ tasks: [t], dispatches: d ? [attempt('d1', 't1', d)] : [] })).computer
    }
    expect(at('failed', { endedAt: T1, outcome: 'failed' })).toEqual({ movable: true })
    expect(at('blocked', { endedAt: T1, closedBy: 'stop' })).toEqual({ movable: true })
    expect(at('dispatched', { endedAt: T1, closedBy: 'stop' })).toEqual({ movable: true })
    expect(at('dispatched', {})).toEqual({})
    expect(at('blocked', {})).toEqual({})
    expect(at('ready')).toEqual({})
    // Astera's own work on the folders of this computer
    expect(at('failed', { endedAt: T1, outcome: 'failed' }, { parentId: 't0' })).toEqual({})
  })

  // Design §14, first row: a computer that cannot be reached before the start
  it('does not answer while its Task waits to start: since when, why, and the way to another one', () => {
    const at = (t: Partial<Task>, over: Partial<OrchState> = {}, why?: string) =>
      only(stateOf({ tasks: [placed('t1', t)], silentRemotes: [{ runtimeId: BOX, at: T1, ...(why ? { why } : {}) }], ...over })).computer
    expect(at({})).toMatchObject({ name: 'build-box', lost: { at: T1, unsent: true }, movable: true })
    expect(at({}, {}, 'RUNTIME_DISCONNECTED')?.lost).toEqual({ at: T1, unsent: true, why: 'disconnected' })
    // After an attempt that is over, too
    expect(at({}, { dispatches: [attempt('d1', 't1', { endedAt: T1, outcome: 'failed', remote: remote() })] })?.lost).toEqual({ at: T1, unsent: true })
    // Not one that waits for something else, nor one of a Run a person stopped
    expect(at({ status: 'pending' })).not.toHaveProperty('lost')
    expect(at({}, { runs: [{ ...run, paused: true }] })).not.toHaveProperty('lost')
    expect(at({}, { silentRemotes: [{ runtimeId: 'rt_other', at: T1 }] })).not.toHaveProperty('lost')
  })

  it('is the name it had when the work went there, else its id', () => {
    expect(open({ computer: 'old-name' }).computer?.name).toBe('old-name')
    const nameless = placed('t1')
    delete nameless.placement!.names
    expect(only(stateOf({ tasks: [nameless] })).computer?.name).toBe(BOX)
  })

  it('has the session there to open while and after it works', () => {
    expect(open({ sessionId: 'ses_9' }).computer?.sessionId).toBe('ses_9')
    const done = stateOf({ tasks: [placed('t1', { status: 'completed' })], dispatches: [attempt('d1', 't1', { outcome: 'succeeded', endedAt: T2, remote: remote({ sessionId: 'ses_9', result: evidence }) })] })
    expect(only(done).computer).toEqual({ name: 'build-box', runtimeId: BOX, provider: 'codex', accounts: ['Work'], sessionId: 'ses_9' })
  })

  it('a Job another computer handed over is marked', () => {
    expect(rowOf(stateOf({ tasks: [task('t1')] }, { computers: undefined, placed: { key: 'k', from: 'laptop', base } })).placed).toBe(true)
  })
})

describe('what its computer does with it', () => {
  it.each<[Partial<RemoteWork>, unknown]>([
    [{ phase: 'sending' }, { at: 'sending' }],
    [{ phase: 'fetching' }, { at: 'fetching' }],
    [{ state: { at: 'done', outcome: 'succeeded', evidence } }, { at: 'fetching' }],
    [{ state: { at: 'held', hold: { why: 'disk', free: 1, keep: 2 } } }, { at: 'held', hold: { why: 'disk', free: 1, keep: 2 } }],
    // A reason a newer version there gives and this one cannot read: it waits, and this says no more
    [{ state: { at: 'held', hold: { why: 'weather' } as never } }, { at: 'held' }],
    [{ state: { at: 'checking', done: 2, of: 3 } }, { at: 'checking', done: 2, of: 3 }],
    [{ state: { at: 'repairing', n: 1, of: 3 } }, { at: 'repairing', n: 1, of: 3 }],
    [{ state: { at: 'reviewing' } }, { at: 'reviewing' }],
    [{ state: { at: 'limit', until: T3 } }, { at: 'limit', until: T3 }]
  ])('%j', (r, step) => {
    const t = open(r)
    expect(t.computer?.step).toEqual(step)
    expect(nodeMetaOf(t)).toEqual({ kind: 'remote-step', step })
  })

  it('says no step while its worker just works, and the agent stands in the line', () => {
    const t = open({ state: { at: 'working' } })
    expect(t.computer).not.toHaveProperty('step')
    expect(nodeMetaOf(t)).toEqual({ kind: 'provider', provider: 'codex' })
  })

  it('waits on a person when its screen does', () => {
    expect(nodeMetaOf(open({ state: { at: 'working', blocked: true } }))).toEqual({ kind: 'needs-person', ask: 'input' })
    // Not once it does not answer: what its screen shows now is not known
    expect(open({ state: { at: 'working', blocked: true }, lostAt: T1 })).not.toHaveProperty('needsPerson')
  })

  it('does not answer since then, before anything was sent or after, and for a cause a person mends', () => {
    expect(open({ lostAt: T1, state: { at: 'checking', done: 1, of: 2 } }).computer).toMatchObject({ lost: { at: T1 } })
    expect(open({ phase: 'sending', lostAt: T1 }).computer?.lost).toEqual({ at: T1, unsent: true })
    expect(open({ lostAt: T1, lostWhy: 'RUNTIME_AUTH_FAILED' }).computer?.lost).toEqual({ at: T1, why: 'unpaired' })
    expect(open({ lostAt: T1, lostWhy: 'RUNTIME_DISCONNECTED' }).computer?.lost).toEqual({ at: T1, why: 'disconnected' })
    // The pairing was removed on this computer: no wait mends that either
    expect(open({ lostAt: T1, lostWhy: 'RUNTIME_NOT_FOUND' }).computer?.lost).toEqual({ at: T1, why: 'unpaired' })
    expect(open({ lostAt: T1, lostWhy: 'REMOTE_TIMEOUT' }).computer?.lost).toEqual({ at: T1 })
    expect(nodeMetaOf(open({ lostAt: T1 }))).toEqual({ kind: 'remote-lost', at: T1 })
  })

  it('an answered loss, or an attempt that is over, says neither', () => {
    const over = stateOf({ tasks: [placed('t1', { status: 'failed' })], dispatches: [attempt('d1', 't1', { endedAt: T2, remote: remote({ lostAt: T1 }) })] })
    expect(only(over).computer).toEqual({ name: 'build-box', runtimeId: BOX, provider: 'codex', accounts: ['Work'], movable: true })
  })

  it('what it asks is answered here although the Task is not blocked', () => {
    const gates: Gate[] = [{ id: 'gat_9', runId: 'run_1', taskId: 't1', question: 'Disk or memory?', status: 'open', createdAt: T1 }]
    const t = open({ state: { at: 'question', questionId: 'gat_9', text: 'Disk or memory?', who: 'person' } }, { gates })
    expect(t.status).toBe('dispatched')
    expect(nodeMetaOf(t)).toEqual({ kind: 'gate', question: 'Disk or memory?' })
    expect(canAnswerGate(t)).toBe(true)
    expect(canAnswerGate({ ...t, computer: undefined })).toBe(false)
    expect(canAnswerGate({ ...t, computer: undefined, status: 'blocked' })).toBe(true)
  })
})

describe('the timeline of a Task on another computer', () => {
  const linesOf = (s: OrchState) => timelineFor(s, 'run_1', () => false).filter((e) => e.taskId === 't1' && e.kind !== 'task-created')

  it('says where it began with how many commits, each loss with its end, and what came back', () => {
    const r = remote({ sentCommits: 3, breaks: [{ at: T1, backAt: T2 }, { at: T3 }], result: evidence })
    const s = stateOf({ tasks: [placed('t1', { status: 'completed' })], dispatches: [attempt('d1', 't1', { outcome: 'succeeded', endedAt: T4, remote: r })] })
    expect(linesOf(s).map((e) => [e.kind, e.at, e.computer, e.commits])).toEqual([
      ['dispatch-started', NOW, 'build-box', 3],
      ['remote-lost', T1, 'build-box', undefined],
      ['remote-back', T2, 'build-box', undefined],
      ['remote-lost', T3, 'build-box', undefined],
      ['remote-fetched', T4, 'build-box', 2]
    ])
    expect(new Set(linesOf(s).map((e) => `${e.kind}:${e.sourceId}`)).size).toBe(5)
  })

  it('says a move from one computer to the other, and none for a second attempt on the same one', () => {
    const s = stateOf({
      tasks: [task('t1', { status: 'dispatched' })],
      dispatches: [
        attempt('d1', 't1', { endedAt: T1, superseded: true, remote: remote() }),
        attempt('d2', 't1', { startedAt: T2, endedAt: T3, remote: undefined, sessionId: 's2' }),
        attempt('d3', 't1', { startedAt: T4, remote: undefined, sessionId: 's3' })
      ]
    })
    expect(linesOf(s).map((e) => [e.kind, e.at])).toEqual([['dispatch-started', NOW], ['remote-moved', T2], ['dispatch-started', T2], ['dispatch-started', T4]])
    expect(linesOf(s)[1].moved).toEqual({ from: 'build-box' })
  })

  it('says a move of a Task whose revision had no attempt yet', () => {
    const s = stateOf({
      tasks: [placed('t1', { status: 'dispatched', revision: 2 })],
      dispatches: [attempt('d1', 't1', { endedAt: T1, outcome: 'succeeded', remote: remote() }), attempt('d2', 't1', { startedAt: T2, revision: 2, remote: remote({ runtimeId: 'rt_mac', computer: 'studio' }) })]
    })
    expect(linesOf(s).find((e) => e.kind === 'remote-moved')?.moved).toEqual({ from: 'build-box', to: 'studio' })
  })

  it('a Task here says nothing of computers', () => {
    const s = stateOf({ tasks: [task('t1', { status: 'dispatched' })], dispatches: [attempt('d1', 't1')] })
    expect(linesOf(s)[0]).not.toHaveProperty('computer')
  })
})

describe('what is answered of it from the command line', () => {
  const s = stateOf({
    tasks: [placed('t1', { status: 'completed', reviewIssues: [] })],
    dispatches: [attempt('d1', 't1', { outcome: 'succeeded', endedAt: T4, git: { base, head }, report: 'done', remote: remote({ result: evidence }) })]
  })

  it('the result has the review and the limits its computer told', () => {
    const r = collaborationResultOf(s, 't1', undefined, [], { paths: ['a.ts'] })!
    expect(r).toMatchObject({
      computer: 'build-box',
      agentId: 'codex',
      observed: { baseCommit: base, resultCommit: head, changedPaths: ['a.ts'], review: { reviewer: 'Claude', verdict: 'approved', blocking: 0, revision: 1, sameAgent: false } }
    })
    expect(r.limitations).toContain('nothing was pushed')
    // It is no session of this computer
    expect(r).not.toHaveProperty('sessionId')
    expect(r.refs).not.toHaveProperty('transcript')
  })

  it('one Task says its computer, and each attempt the one it ran on', () => {
    expect(taskDetailOf(s, 't1')).toMatchObject({ computer: 'build-box', attempts: [{ id: 'd1', computer: 'build-box' }] })
    expect(taskDetailOf(stateOf({ tasks: [task('t1')] }), 't1')).not.toHaveProperty('computer')
  })
})
