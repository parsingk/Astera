// Universal agents Task 12 (`tasks revise`, the plan's task-revise; ADR-UA-05): a finished Task goes back to its agent
// with an instruction, as a new revision of the same Task, at most MAX_REVISIONS times.
import { describe, it, expect } from 'vitest'
import { applyValidationResult, applyWorkerDone, createJob, createTask, emptyState, openDispatch, startJobRun, type OrchState } from './state'
import { MAX_REVISIONS, REVISION_REPORT_MAX, planRevision, revisionSectionOf } from './revise'
import { isOverrideCompletion } from './convergence'
import type { CheckResult, Dispatch, Task } from './types'

const NOW = '2026-12-10T00:00:00.000Z'
const LATER = '2026-12-10T01:00:00.000Z'
const unwrap = <T>(r: { ok: boolean } & Record<string, unknown>): { state: OrchState; value: T } => {
  if (!r.ok) throw new Error(`expected ok, got ${String(r.error)}`)
  return { state: r.state as OrchState, value: r.value as T }
}
const planned = (r: ReturnType<typeof planRevision>): OrchState => {
  if (!r.ok) throw new Error(`expected a plan, got ${r.status} ${r.error}`)
  return r.next
}
const taskOf = (s: OrchState, id: string): Task => s.tasks.find((t) => t.id === id)!
const ARGS = { provider: 'codex' as const, accountId: 'acc1', cwd: 'D:/p', specPath: 'x' }

/** One attempt of `taskId` that reports `body` with `outcome`, opened on `sessionId`. */
function attempt(s: OrchState, taskId: string, sessionId: string, body: string, outcome: 'succeeded' | 'failed' = 'succeeded', extra: { retryOf?: string } = {}) {
  const d = unwrap<Dispatch>(openDispatch(s, { ...ARGS, taskId, sessionId, ...extra }, NOW) as never)
  const done = unwrap(applyWorkerDone(d.state, { taskId, dispatchId: d.value.id, outcome, subject: 's', body }, NOW) as never)
  return { state: done.state, dispatch: d.value }
}

/** A Run with Task A, attempted once with `report`, and Task B built on A. `a` adds fields to A as it is made. */
function seeded(o: { report?: string; a?: Partial<Parameters<typeof createTask>[1]>; outcome?: 'succeeded' | 'failed' } = {}) {
  const job = unwrap<{ id: string }>(createJob(emptyState(), { objective: 'o', cwd: 'D:/p' }, NOW) as never)
  const run = unwrap<{ id: string }>(startJobRun(job.state, job.value.id, NOW) as never)
  const runId = run.value.id
  const a = unwrap<{ id: string }>(createTask(run.state, { runId, title: 'A', spec: 'do A', deps: [], accountIds: ['acc1'], ...o.a }, NOW) as never)
  const b = unwrap<{ id: string }>(createTask(a.state, { runId, title: 'B', spec: 'do B', deps: [a.value.id], accountIds: ['acc1'] }, NOW) as never)
  const done = attempt(b.state, a.value.id, 'w1', o.report ?? 'I did A.', o.outcome)
  return { s: done.state, runId, a: a.value.id, b: b.value.id, first: done.dispatch }
}

/** `s` with Task `id` changed by `over`. */
const withTask = (s: OrchState, id: string, over: Partial<Task>): OrchState => ({ ...s, tasks: s.tasks.map((t) => (t.id === id ? { ...t, ...over } : t)) })

describe('planRevision', () => {
  it('sends a completed Task back as revision 2: ready, the old round gone, its dependents pending, and the next attempt on revision 2', () => {
    const { s, a, b } = seeded()
    expect(taskOf(s, a).status).toBe('completed')
    expect(taskOf(s, b).status).toBe('ready')
    const before = withTask(s, a, {
      checks: [{ configId: 'c1', name: 'Tests', status: 'passed', exitCode: 0 }],
      checkHistory: { c1: ['failed', 'passed'] },
      reviewIssues: [{ severity: 'low', title: 'naming', blocking: false } as never],
      lastFailure: 'Tests',
      checkResume: { dispatchId: 'd0', done: [], rest: ['c1'] },
      reviewFileToolsOnly: true,
      completionOverride: { reason: 'forced', at: NOW },
      completionOverrideBy: 'person',
      policySnapshot: { key: 'policy-1', capturedAt: NOW },
      hostPlaced: true,
      consecutiveFailures: 0
    })
    const next = planned(planRevision(before, a, '  Rename the flag to --verbose.  ', 'sess-coord', LATER))
    const t = taskOf(next, a)
    expect(t).toMatchObject({
      status: 'ready',
      revision: 2,
      revisionRequests: [{ revision: 2, instruction: 'Rename the flag to --verbose.', by: 'sess-coord', at: LATER }],
      policySnapshot: { key: 'policy-1', capturedAt: NOW },
      hostPlaced: true,
      consecutiveFailures: 0,
      updatedAt: LATER
    })
    for (const gone of ['checks', 'checkHistory', 'reviewIssues', 'lastFailure', 'checkResume', 'reviewFileToolsOnly', 'completionOverride', 'completionOverrideBy'])
      expect(t, gone).not.toHaveProperty(gone)
    expect(taskOf(next, b).status).toBe('pending')
    // The next attempt is on revision 2, and the first one stays on revision 1
    const d = unwrap<Dispatch>(openDispatch(next, { ...ARGS, taskId: a, sessionId: 'w2' }, LATER) as never)
    expect(d.value.revision).toBe(2)
    expect(next.dispatches[0]).not.toHaveProperty('revision')
  })

  it('takes a failed Task, its circuit cleared so it can be placed, and a blocked one, whose open question the revision answers', () => {
    const failed = seeded({ outcome: 'failed' })
    const broken = withTask(failed.s, failed.a, { consecutiveFailures: 3 })
    const t = taskOf(planned(planRevision(broken, failed.a, 'try another way', 'person', LATER)), failed.a)
    expect(t).toMatchObject({ status: 'ready', revision: 2, consecutiveFailures: 0 })

    const { s, a, runId } = seeded()
    const blocked: OrchState = {
      ...withTask(s, a, { status: 'blocked' }),
      gates: [
        { id: 'g1', runId, taskId: a, question: 'Repairs ran out', kind: 'convergence-exhausted', status: 'open', createdAt: NOW },
        { id: 'g0', runId, taskId: a, question: 'old', status: 'resolved', resolution: 'x', createdAt: NOW, resolvedAt: NOW }
      ]
    }
    const next = planned(planRevision(blocked, a, 'narrow it down', 'person', LATER))
    expect(taskOf(next, a)).toMatchObject({ status: 'ready', revision: 2 })
    expect(next.gates.find((g) => g.id === 'g1')).toMatchObject({ status: 'resolved', resolution: 'superseded by revision 2', resolvedAt: LATER })
    expect(next.gates.find((g) => g.id === 'g0')).toMatchObject({ resolution: 'x', resolvedAt: NOW })
  })

  it('refuses a Task that is not finished, and one with an attempt still open', () => {
    const { s, a } = seeded()
    for (const status of ['pending', 'ready', 'dispatched', 'validating', 'reviewing'] as const) {
      const r = planRevision(withTask(s, a, { status }), a, 'x', 'person', LATER)
      expect(r, status).toEqual({ ok: false, status: 409, error: `task ${a} is ${status}; only a completed, failed or blocked Task can be revised` })
    }
    const open = { ...s, dispatches: [...s.dispatches, { ...s.dispatches[0], id: 'd_open', outcome: undefined, endedAt: undefined }] }
    expect(planRevision(open, a, 'x', 'person', LATER)).toEqual({ ok: false, status: 409, error: 'attempt d_open is still open' })
  })

  it('refuses while a Task built on it has started, down the whole chain, in tasks-repair’s words', () => {
    const { s, a, b } = seeded()
    const r = planRevision(withTask(s, b, { status: 'dispatched' }), a, 'x', 'person', LATER)
    expect(r).toEqual({ ok: false, status: 409, error: `task ${b} (B) already started on its result` })
    // Two steps down
    const c: Task = { ...taskOf(s, b), id: 'tC', title: 'C', deps: [b], status: 'validating' }
    expect(planRevision({ ...s, tasks: [...s.tasks, c] }, a, 'x', 'person', LATER)).toMatchObject({ ok: false, status: 409, error: 'task tC (C) already started on its result' })
    // A dependent back at ready that has had an attempt started on A's result
    const tried = { ...s, dispatches: [...s.dispatches, { ...s.dispatches[0], id: 'd_b', taskId: b }] }
    expect(planRevision(tried, a, 'x', 'person', LATER)).toMatchObject({ ok: false, status: 409, error: `task ${b} (B) already started on its result` })
  })

  it('refuses when the Run has ended, or is carried through GitHub', () => {
    const { s, a, b, runId } = seeded()
    const stamped = { ...s, runs: s.runs.map((r) => ({ ...r, endedAt: NOW })) }
    expect(planRevision(stamped, a, 'x', 'person', LATER)).toEqual({ ok: false, status: 409, error: `run ${runId} ended at ${NOW}` })
    // Every Task done: the Run's outcome is final even before the Host stamps it
    const allDone = withTask(s, b, { status: 'completed' })
    expect(planRevision(allDone, a, 'x', 'person', LATER)).toEqual({ ok: false, status: 409, error: `run ${runId} has ended (completed)` })
    const lifecycle: Task = { ...taskOf(s, b), id: 'tL', title: 'GitHub', kind: 'lifecycle', deps: [a, b], status: 'pending' }
    const carried = planRevision({ ...s, tasks: [...s.tasks, lifecycle] }, a, 'x', 'person', LATER)
    expect(carried).toEqual({ ok: false, status: 409, error: `run ${runId} is carried through GitHub now (its lifecycle Task tL is open): no Task of it can be revised until that ends` })
  })

  it('allows five revisions and refuses the sixth', () => {
    let { s, a } = seeded()
    for (let n = 2; n <= MAX_REVISIONS + 1; n++) {
      s = planned(planRevision(s, a, `change ${n}`, 'person', LATER))
      expect(taskOf(s, a).revision).toBe(n)
      s = attempt(s, a, `w${n}`, `report ${n}`).state
    }
    expect(taskOf(s, a).revisionRequests).toHaveLength(MAX_REVISIONS)
    expect(planRevision(s, a, 'once more', 'person', LATER)).toEqual({ ok: false, status: 409, error: 'this Task has had 5 revisions' })
  })

  it('keeps the key on the request it made', () => {
    const { s, a } = seeded()
    expect(taskOf(planned(planRevision(s, a, 'x', 'person', LATER, 'k-1')), a).revisionRequests).toEqual([{ revision: 2, instruction: 'x', by: 'person', at: LATER, key: 'k-1' }])
  })

  it('refuses an empty or overlong instruction, an unknown Task, a plan’s Task, a lifecycle Task and one never attempted', () => {
    const { s, a, b } = seeded()
    expect(planRevision(s, a, '  ', 'person', LATER)).toMatchObject({ ok: false, status: 400 })
    expect(planRevision(s, a, 'x'.repeat(20_001), 'person', LATER)).toMatchObject({ ok: false, status: 400 })
    expect(planRevision(s, 'nope', 'x', 'person', LATER)).toMatchObject({ ok: false, status: 400, error: 'unknown task: nope' })
    const plan: Task = { ...taskOf(s, a), id: 'tP', runId: undefined, jobId: s.jobs[0].id }
    expect(planRevision({ ...s, tasks: [...s.tasks, plan] }, 'tP', 'x', 'person', LATER)).toMatchObject({ ok: false, status: 409 })
    expect(planRevision(withTask(s, a, { kind: 'lifecycle' }), a, 'x', 'person', LATER)).toMatchObject({ ok: false, status: 409 })
    expect(planRevision(withTask(s, b, { status: 'failed' }), b, 'x', 'person', LATER)).toEqual({ ok: false, status: 409, error: `task ${b} has no attempt to revise` })
    // A cancelled Task stays cancelled: a revision does not bring it back
    const cancelled = withTask(s, a, { status: 'failed', cancelled: { by: 'person', at: NOW, confirmed: true } })
    expect(planRevision(cancelled, a, 'x', 'person', LATER)).toEqual({ ok: false, status: 409, error: `task ${a} was cancelled` })
  })
})

describe('revisionSectionOf', () => {
  it('is nothing on revision 1, and on a revision the instruction with the previous revision’s last report', () => {
    const { s, a } = seeded({ report: 'first words' })
    expect(revisionSectionOf(s, taskOf(s, a))).toBeUndefined()
    // A second attempt of revision 1 is the one whose words are quoted
    const retried = attempt(withTask(s, a, { status: 'failed' }), a, 'w1b', 'second words', 'failed').state
    const r2 = planned(planRevision(retried, a, 'Do it again, smaller.', 'person', LATER))
    expect(revisionSectionOf(r2, taskOf(r2, a))).toEqual({ revision: 2, instruction: 'Do it again, smaller.', report: 'second words', cut: false })
    // Revision 3 quotes revision 2's attempt, not revision 1's
    const done2 = attempt(r2, a, 'w2', 'revision two words').state
    const r3 = planned(planRevision(done2, a, 'Now the docs.', 'person', LATER))
    expect(revisionSectionOf(r3, taskOf(r3, a))).toMatchObject({ revision: 3, instruction: 'Now the docs.', report: 'revision two words' })
  })

  it('cuts the report to its last 4 000 characters, and says when there is none', () => {
    const long = `${'a'.repeat(100)}${'b'.repeat(REVISION_REPORT_MAX)}`
    const { s, a } = seeded({ report: long })
    const r2 = planned(planRevision(s, a, 'x', 'person', LATER))
    expect(revisionSectionOf(r2, taskOf(r2, a))).toEqual({ revision: 2, instruction: 'x', report: 'b'.repeat(REVISION_REPORT_MAX), cut: true })
    const silent = { ...r2, dispatches: r2.dispatches.map(({ report: _r, ...d }) => d) }
    expect(revisionSectionOf(silent, taskOf(silent, a))).toEqual({ revision: 2, instruction: 'x', report: null, cut: false })
  })
})

// Review Focus 3: a revision never reuses the previous revision's checks or review verdict to complete
describe('a revision is checked and reviewed afresh', () => {
  const round = (configId: string, status: 'passed' | 'failed'): CheckResult[] => [{ configId, name: configId, status, exitCode: status === 'passed' ? 0 : 1 }]

  /** Task A with one check, failed once then passed on a retry: revision 1 completed with a history of two rounds. */
  function checkedTwice() {
    const { s, a } = seeded({ a: { validateConfigIds: ['c1'] } })
    const failed = unwrap(applyValidationResult(s, { taskId: a, results: round('c1', 'failed') }, NOW) as never).state
    expect(taskOf(failed, a).status).toBe('failed')
    const retried = attempt(failed, a, 'w1b', 'fixed', 'succeeded', { retryOf: s.dispatches[0].id }).state
    const passed = unwrap(applyValidationResult(retried, { taskId: a, results: round('c1', 'passed') }, NOW) as never).state
    expect(taskOf(passed, a)).toMatchObject({ status: 'completed', checkHistory: { c1: ['failed', 'passed'] }, lastFailure: expect.any(String) })
    return { s: passed, a }
  }

  it('revision 2’s round counts only its own results: no history, instability or failure of revision 1 carries over', () => {
    const { s, a } = checkedTwice()
    const policy = { maxFixAttempts: 3, blockingSeverity: 'high' } as never
    expect(isOverrideCompletion(taskOf(s, a), policy)).toBe(false)
    const revised = planned(planRevision(s, a, 'x', 'person', LATER))
    // Nothing of revision 1's passed round is left for a completion to lean on
    expect(isOverrideCompletion(taskOf(revised, a), policy)).toBe(true)
    const worked = attempt(revised, a, 'w2', 'revision two').state
    expect(taskOf(worked, a).status).toBe('validating')
    expect(taskOf(worked, a).checks).toBeUndefined()
    const failed = unwrap<Task>(applyValidationResult(worked, { taskId: a, results: round('c1', 'failed') }, LATER) as never)
    // Read with revision 1's history, failed → passed → failed would mark the check unstable
    expect(failed.value.checkHistory).toEqual({ c1: ['failed'] })
    expect(failed.value.checks).toEqual([{ configId: 'c1', name: 'c1', status: 'failed', exitCode: 1 }])
    // And a passing round leaves no failure behind from revision 1's
    const passed = unwrap<Task>(applyValidationResult(worked, { taskId: a, results: round('c1', 'passed') }, LATER) as never)
    expect(passed.value).toMatchObject({ status: 'completed', checkHistory: { c1: ['passed'] } })
    expect(passed.value).not.toHaveProperty('lastFailure')
  })

  it('revision 2 is reviewed again: revision 1’s verdict does not complete it', () => {
    const { s, a } = seeded({ a: { reviewRequested: true } })
    const approved = withTask(s, a, { status: 'completed', reviewIssues: [] })
    const revised = planned(planRevision(approved, a, 'x', 'person', LATER))
    expect(taskOf(revised, a)).not.toHaveProperty('reviewIssues')
    const worked = attempt(revised, a, 'w2', 'revision two').state
    expect(taskOf(worked, a).status).toBe('reviewing')
  })
})
