// IDE-04: what of every project's Jobs waits for a person, stands at a usage limit, failed or is done, folded from the one
// state the Jobs view is folded from
import { describe, expect, it } from 'vitest'
import { jobNeedsOf, type JobNeedsFrom } from './jobNeeds'
import { emptyState, type OrchState } from './state'
import { ensureProject } from './projects'
import { permissionText } from './exec/permissionText'
import { FAILURE_LIMIT, type CheckResult, type Dispatch, type Gate, type Job, type JobRun, type Message, type Task } from './types'
import { absPath } from '../testPaths'

const T = (m: number): string => new Date(Date.UTC(2027, 0, 2, 10, m)).toISOString()
const at = (m: number): number => Date.parse(T(m))
const job = (id: string, over: Partial<Job> = {}): Job => ({ id, objective: `objective ${id}`, cwd: absPath('shop'), createdAt: T(0), ...over }) as Job
const run = (id: string, jobId: string, over: Partial<JobRun> = {}): JobRun => ({ id, jobId, ordinal: 1, createdAt: T(0), ...over })
const task = (id: string, runId: string, over: Partial<Task> = {}): Task =>
  ({ id, runId, title: `task ${id}`, spec: '', deps: [], status: 'dispatched', consecutiveFailures: 0, createdAt: T(0), updatedAt: T(0), ...over }) as Task
const attempt = (id: string, taskId: string, over: Partial<Dispatch> = {}): Dispatch =>
  ({ id, taskId, sessionId: `s_${id}`, startedAt: T(1), provider: 'claude', accountId: 'acc', cwd: absPath('shop'), specPath: '', workerState: 'ready', retained: false, ...over }) as Dispatch
const gate = (id: string, taskId: string, over: Partial<Gate> = {}): Gate => ({ id, runId: 'run_1', taskId, question: 'Which order?', status: 'open', createdAt: T(3), ...over }) as Gate
const check = (name: string, status: CheckResult['status'], over: Partial<CheckResult> = {}): CheckResult => ({ configId: name, name, status, ...over }) as CheckResult
const state = (over: Partial<OrchState>): OrchState => ({ ...emptyState(), ...over })
const from = (over: Partial<JobNeedsFrom> = {}): JobNeedsFrom => ({ isKnownSession: () => true, needsPersonOf: () => null, worktrees: [], waitOf: () => ({}), isLiveSession: () => false, now: T(40), ...over })
const failed = { status: 'failed' as const, consecutiveFailures: FAILURE_LIMIT }

describe('jobNeedsOf: what waits for an answer', () => {
  it('lists an open question of every project, each with the project it is in', () => {
    const reg = ensureProject(emptyState(), { path: absPath('pay'), now: T(0) })
    const s = state({
      projects: reg.state.projects,
      jobs: [job('job_1'), job('job_2', { projectId: reg.project.id, cwd: absPath('elsewhere'), source: { title: 'PAY-1 retry' } as never })],
      runs: [run('run_1', 'job_1'), run('run_2', 'job_2')],
      tasks: [task('t1', 'run_1'), task('t2', 'run_2')],
      gates: [gate('g1', 't1'), gate('g2', 't2', { runId: 'run_2', question: 'Which bank?', createdAt: T(4) }), gate('g3', 't1', { status: 'resolved' })]
    })
    expect(jobNeedsOf(s, from()).items).toEqual([
      { key: 'question:g1', kind: 'waiting', title: 'objective job_1', project: { path: absPath('shop'), name: 'shop' }, open: { runId: 'run_1' }, ask: 'question', detail: 'Which order?', at: at(3) },
      { key: 'question:g2', kind: 'waiting', title: 'PAY-1 retry', project: { path: absPath('pay'), name: reg.project.name }, open: { runId: 'run_2' }, ask: 'question', detail: 'Which bank?', at: at(4) }
    ])
  })

  it('puts a Job made in a worktree under its repository', () => {
    const s = state({ jobs: [job('job_1', { cwd: absPath('wt', 'a') })], runs: [run('run_1', 'job_1')], tasks: [task('t1', 'run_1')], gates: [gate('g1', 't1')] })
    const worktrees = [{ path: absPath('wt', 'a'), repoPath: absPath('shop') }] as JobNeedsFrom['worktrees']
    expect(jobNeedsOf(s, from({ worktrees })).items[0].project).toEqual({ path: absPath('shop'), name: 'shop' })
  })

  it('says what an external agent asks leave for', () => {
    const question = permissionText('en', 'Copilot', { title: 'npm test', kind: 'execute' })
    const s = state({
      jobs: [job('job_1')],
      runs: [run('run_1', 'job_1')],
      tasks: [task('t1', 'run_1')],
      dispatches: [attempt('d1', 't1', { externalAgent: { id: 'x', name: 'Copilot' } })],
      messages: [{ id: 'm1', runId: 'run_1', type: 'question', dispatchId: 'd1', subject: '', body: question, answered: false, createdAt: T(5) } as Message]
    })
    expect(jobNeedsOf(s, from()).items).toMatchObject([{ key: 'question:m1', kind: 'waiting', ask: 'permission', detail: 'npm test', at: at(5) }])
  })

  it('lists the worker at a prompt of its own screen, as its Job and not as a session', () => {
    const s = state({ jobs: [job('job_1')], runs: [run('run_1', 'job_1')], tasks: [task('t1', 'run_1')], dispatches: [attempt('d1', 't1')] })
    const r = jobNeedsOf(s, from({ needsPersonOf: () => 'permission', waitOf: () => ({ detail: 'npm test', at: at(6) }) }))
    expect(r.items).toEqual([
      { key: 'session:s_d1', kind: 'waiting', title: 'objective job_1', project: { path: absPath('shop'), name: 'shop' }, open: { runId: 'run_1' }, ask: 'permission', detail: 'npm test', at: at(6) }
    ])
    expect([...r.sessions]).toEqual(['s_d1'])
  })

  it('names the Task where its Job has several and nothing else says what is asked', () => {
    const s = state({ jobs: [job('job_1')], runs: [run('run_1', 'job_1')], tasks: [task('t1', 'run_1'), task('t2', 'run_1', { status: 'ready' })], dispatches: [attempt('d1', 't1')] })
    expect(jobNeedsOf(s, from({ needsPersonOf: () => 'input' })).items).toMatchObject([{ ask: 'input', detail: 'task t1' }])
  })

  it('counts one Task once, whichever of its questions and its screen wait', () => {
    const s = state({ jobs: [job('job_1')], runs: [run('run_1', 'job_1')], tasks: [task('t1', 'run_1')], dispatches: [attempt('d1', 't1')], gates: [gate('g2', 't1', { createdAt: T(9) }), gate('g1', 't1')] })
    const r = jobNeedsOf(s, from({ needsPersonOf: () => 'input' }))
    expect(r.items.map((i) => i.key)).toEqual(['question:g1'])
    expect([...r.sessions]).toEqual(['s_d1'])
  })

  it('leaves out a question whose Task or Job is gone', () => {
    const s = state({ jobs: [], runs: [run('run_1', 'job_1')], tasks: [task('t1', 'run_1')], gates: [gate('g1', 't1'), gate('g2', 'gone')] })
    expect(jobNeedsOf(s, from()).items).toEqual([])
  })
})

describe('jobNeedsOf: what stands at a usage limit', () => {
  const stopped = (over: Record<string, unknown>): Partial<Dispatch> => ({ resumes: [{ stoppedAt: T(2), reason: 'waiting', fromAccountId: 'acc', ...over }] as Dispatch['resumes'] })
  it('is one line for a Job, with the first reset that is known', () => {
    const s = state({
      jobs: [job('job_1')],
      runs: [run('run_1', 'job_1')],
      tasks: [task('t1', 'run_1'), task('t2', 'run_1'), task('t3', 'run_1')],
      dispatches: [attempt('d1', 't1', stopped({ resetsAt: T(50) })), attempt('d2', 't2', stopped({ resetsAt: T(40) })), attempt('d3', 't3', stopped({}))]
    })
    const r = jobNeedsOf(s, from())
    expect(r.items).toEqual([{ key: 'limit:run_1', kind: 'limit', title: 'objective job_1', project: { path: absPath('shop'), name: 'shop' }, open: { runId: 'run_1' }, resetsAt: at(40) }])
    expect([...r.sessions].sort()).toEqual(['s_d1', 's_d2', 's_d3'])
  })
  it('gives no time where none is known, and no line while it moves to another account or went on', () => {
    const of = (over: Record<string, unknown>) =>
      jobNeedsOf(state({ jobs: [job('job_1')], runs: [run('run_1', 'job_1')], tasks: [task('t1', 'run_1')], dispatches: [attempt('d1', 't1', stopped(over))] }), from()).items
    expect(of({})).toHaveLength(1)
    expect(of({})[0]).not.toHaveProperty('resetsAt')
    expect(of({ reason: 'switching' })).toEqual([])
    expect(of({ resumedAt: T(3) })).toEqual([])
  })
})

describe('jobNeedsOf: what ended', () => {
  const ended = (tasks: Task[], over: Partial<JobRun> = {}): OrchState => state({ jobs: [job('job_1')], runs: [run('run_1', 'job_1', { endedAt: T(20), ...over })], tasks })
  it('is a failed Run with the checks that did not pass', () => {
    const r = jobNeedsOf(ended([task('t1', 'run_1', { ...failed, checks: [check('lint', 'passed'), check('unit', 'failed'), check('e2e', 'not-run')] })]), from())
    expect(r.items).toEqual([
      { key: 'run:run_1', kind: 'failed', title: 'objective job_1', project: { path: absPath('shop'), name: 'shop' }, open: { runId: 'run_1' }, at: at(20), checks: { passed: 1, total: 3, failed: ['unit'] } }
    ])
  })
  it('names the Task that failed where no check did', () => {
    const r = jobNeedsOf(ended([task('t1', 'run_1', { status: 'completed' }), task('t2', 'run_1', failed)]), from())
    expect(r.items).toMatchObject([{ kind: 'failed', detail: 'task t2' }])
    expect(r.items[0]).not.toHaveProperty('checks')
  })
  it('is a done Run with what its checks came to, leaving out the ones a person skipped', () => {
    const r = jobNeedsOf(ended([task('t1', 'run_1', { status: 'completed', checks: [check('unit', 'passed'), check('e2e', 'not-run', { skipped: true })] })]), from())
    expect(r.items).toMatchObject([{ key: 'run:run_1', kind: 'done', at: at(20), checks: { passed: 1, total: 1, failed: [] } }])
  })
  it('is a Job by its newest Run alone', () => {
    const s = state({
      jobs: [job('job_1')],
      runs: [run('run_2', 'job_1', { ordinal: 2, endedAt: T(30) }), run('run_1', 'job_1', { endedAt: T(20) })],
      tasks: [task('t1', 'run_1', failed), task('t2', 'run_2', { status: 'completed' })]
    })
    expect(jobNeedsOf(s, from()).items.map((i) => [i.key, i.kind])).toEqual([['run:run_2', 'done']])
  })
  it('says nothing of a Job whose newest Run goes on, was stopped, or has no Run', () => {
    const s = state({
      jobs: [job('job_1'), job('job_2'), job('job_3')],
      runs: [run('run_1', 'job_1', { endedAt: T(20) }), run('run_2', 'job_1', { ordinal: 2 }), run('run_3', 'job_2', { paused: true })],
      tasks: [task('t1', 'run_1', failed), task('t2', 'run_2'), task('t3', 'run_3', { status: 'ready' }), { ...task('t4', ''), runId: undefined, jobId: 'job_3', status: 'completed' } as Task]
    })
    expect(jobNeedsOf(s, from()).items).toEqual([])
  })
  it('is a failed Run as well where a Task failed and nothing tries it again, as of when it did', () => {
    const tasks = [task('t1', 'run_1', { status: 'completed' }), task('t2', 'run_1', { status: 'failed', consecutiveFailures: 1, updatedAt: T(25) }), task('t3', 'run_1', { status: 'pending', deps: ['t2'] })]
    const of = (over: Partial<JobRun>, more: Partial<OrchState> = {}) => jobNeedsOf(state({ jobs: [job('job_1')], runs: [run('run_1', 'job_1', over)], tasks, ...more }), from()).items
    expect(of({})).toEqual([
      { key: 'run:run_1', kind: 'failed', title: 'objective job_1', project: { path: absPath('shop'), name: 'shop' }, open: { runId: 'run_1' }, at: at(25), detail: 'task t2' }
    ])
    // Placed by the app, which never starts a failed Task again
    expect(of({ autoDispatch: true })).toMatchObject([{ kind: 'failed', at: at(25) }])
    // Its coordinator tries it again, another Task is at work, or a person stopped the Run
    expect(of({ coordinatorSessionId: 's_c' })).toEqual([])
    expect(of({ paused: true })).toEqual([])
    expect(of({}, { tasks: [...tasks, task('t4', 'run_1')], dispatches: [attempt('d1', 't4')] })).toEqual([])
  })
  it('leaves such a Run to the session outside that drives it, for as long as that one lives', () => {
    const s = state({ jobs: [job('job_1')], runs: [run('run_1', 'job_1', { externalCoordinatorSessionId: 's_x' })], tasks: [task('t1', 'run_1', { status: 'failed', consecutiveFailures: 1 })] })
    expect(jobNeedsOf(s, from({ isLiveSession: (id) => id === 's_x' })).items).toEqual([])
    expect(jobNeedsOf(s, from()).items).toMatchObject([{ kind: 'failed' }])
  })
  it('counts no check of a carrying that a newer one took the place of', () => {
    const s = ended([
      task('t1', 'run_1', { status: 'completed', checks: [check('unit', 'passed')] }),
      task('t2', 'run_1', { ...failed, kind: 'lifecycle', createdAt: T(5), checks: [check('GitHub CI', 'failed')] }),
      task('t3', 'run_1', { status: 'completed', kind: 'lifecycle', createdAt: T(9), checks: [check('GitHub CI', 'passed')] })
    ])
    expect(jobNeedsOf(s, from()).items).toMatchObject([{ kind: 'done', checks: { passed: 2, total: 2, failed: [] } }])
  })
  it('keeps an older Run that still asks, beside the newest one that ended', () => {
    const s = state({
      jobs: [job('job_1')],
      runs: [run('run_1', 'job_1'), run('run_2', 'job_1', { ordinal: 2, endedAt: T(30) })],
      tasks: [task('t1', 'run_1'), task('t2', 'run_2', { status: 'completed' })],
      gates: [gate('g1', 't1')]
    })
    expect(jobNeedsOf(s, from()).items.map((i) => i.key)).toEqual(['question:g1', 'run:run_2'])
  })
})
