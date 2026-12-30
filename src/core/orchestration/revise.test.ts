// Universal agents Task 12 (`tasks revise`, the plan's task-revise; ADR-UA-05): a finished Task goes back to its agent
// with an instruction, as a new revision of the same Task, at most MAX_REVISIONS times.
import { describe, it, expect } from 'vitest'
import { applyValidationResult, applyWorkerDone, createJob, createTask, emptyState, openDispatch, startJobRun, type OrchState } from './state'
import { MAX_REVISIONS, REVISION_REPORT_MAX, planRevision, reviewRevisionOf, revisionSectionOf } from './revise'
import { isOverrideCompletion, policyOf, repairCountOf, reviewRoundOf, timeBudgetExceeded } from './convergence'
import { worksInCurrentRoot } from './integrate'
import { outcomeOf } from './running'
import { stampRunEnds } from './runRecord'
import { slotsToFill } from './schedule'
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

/** One attempt of `taskId` that reports `body` with `outcome`, opened on `sessionId` at `at` (NOW by default). */
function attempt(
  s: OrchState,
  taskId: string,
  sessionId: string,
  body: string,
  outcome: 'succeeded' | 'failed' = 'succeeded',
  extra: { retryOf?: string; at?: string } = {}
) {
  const { at = NOW, ...open } = extra
  const d = unwrap<Dispatch>(openDispatch(s, { ...ARGS, taskId, sessionId, ...open }, at) as never)
  const done = unwrap(applyWorkerDone(d.state, { taskId, dispatchId: d.value.id, outcome, subject: 's', body }, at) as never)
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
      convergenceStartedAt: NOW,
      suspiciousFiles: ['src/a.test.ts'],
      checked: { head: 'c'.repeat(40), clean: true },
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
    for (const gone of ['checks', 'checkHistory', 'reviewIssues', 'lastFailure', 'checkResume', 'reviewFileToolsOnly', 'completionOverride', 'completionOverrideBy', 'convergenceStartedAt', 'suspiciousFiles', 'checked'])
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
      expect(r, status).toEqual({ ok: false, status: 409, why: 'not-over', error: `task ${a} is ${status}; only a completed, failed or blocked Task can be revised` })
    }
    const open = { ...s, dispatches: [...s.dispatches, { ...s.dispatches[0], id: 'd_open', outcome: undefined, endedAt: undefined }] }
    expect(planRevision(open, a, 'x', 'person', LATER)).toEqual({ ok: false, status: 409, why: 'busy', error: 'attempt d_open is still open' })
  })

  it('refuses while a Task built on it has started, down the whole chain, in tasks-repair’s words', () => {
    const { s, a, b } = seeded()
    const r = planRevision(withTask(s, b, { status: 'dispatched' }), a, 'x', 'person', LATER)
    expect(r).toEqual({ ok: false, status: 409, why: 'built-on', error: `task ${b} (B) already started on its result` })
    // Two steps down
    const c: Task = { ...taskOf(s, b), id: 'tC', title: 'C', deps: [b], status: 'validating' }
    expect(planRevision({ ...s, tasks: [...s.tasks, c] }, a, 'x', 'person', LATER)).toMatchObject({ ok: false, status: 409, error: 'task tC (C) already started on its result' })
    // A dependent back at ready that has had an attempt started on A's result
    const tried = { ...s, dispatches: [...s.dispatches, { ...s.dispatches[0], id: 'd_b', taskId: b }] }
    expect(planRevision(tried, a, 'x', 'person', LATER)).toMatchObject({ ok: false, status: 409, error: `task ${b} (B) already started on its result` })
  })

  // The controller's rulings round, C3: a Run's end is its Tasks', and comes undone when one runs again
  it('takes a Task of an ended Run, completed, failed or blocked', () => {
    const { s, b, runId } = seeded()
    const done = attempt(s, b, 'wB', 'I did B.').state
    const ended = { ...done, runs: done.runs.map((r) => ({ ...r, endedAt: NOW })) }
    expect(outcomeOf(ended, runId)).toBe('completed')
    expect(taskOf(planned(planRevision(ended, b, 'x', 'person', LATER)), b)).toMatchObject({ status: 'ready', revision: 2 })
    // A failed one whose circuit broke ended its Run too
    const failed = withTask(ended, b, { status: 'failed', consecutiveFailures: 3 })
    expect(outcomeOf(failed, runId)).not.toBe('running')
    expect(taskOf(planned(planRevision(failed, b, 'x', 'person', LATER)), b)).toMatchObject({ status: 'ready', revision: 2, consecutiveFailures: 0 })
    expect(planned(planRevision(withTask(ended, b, { status: 'blocked' }), b, 'x', 'person', LATER))).toBeDefined()
  })

  it('refuses a completed Task once its Run was merged or carried through GitHub, and any while a lifecycle Task carries it', () => {
    const { s, a, b, runId } = seeded()
    const done = attempt(s, b, 'wB', 'I did B.').state
    const merged = { ...done, runs: done.runs.map((r) => ({ ...r, mergedAt: NOW })) }
    expect(planRevision(merged, b, 'x', 'person', LATER)).toEqual({
      ok: false,
      status: 409,
      why: 'merged',
      error: `run ${runId} was merged into its project folder at ${NOW}: its work has moved on, so a completed Task of it is not revised`
    })
    const toGitHub = `run ${runId} was carried through GitHub: its work has moved on, so a completed Task of it is not revised`
    // A lifecycle Task that carried it and is done
    const lifecycle: Task = { ...taskOf(done, b), id: 'tL', title: 'GitHub', kind: 'lifecycle', deps: [a, b], status: 'completed' }
    expect(planRevision({ ...done, tasks: [...done.tasks, lifecycle] }, b, 'x', 'person', LATER)).toEqual({ ok: false, status: 409, why: 'github', error: toGitHub })
    // The Host's GitHub record of it: a pull request bound, or a head pushed
    for (const githubState of [{ log: [], seq: 0, binding: { pr: 7 } as never }, { log: [], seq: 0, lastPushedSha: 'c'.repeat(40) }]) {
      const recorded = { ...done, runs: done.runs.map((r) => ({ ...r, githubState })) }
      expect(planRevision(recorded, b, 'x', 'person', LATER), JSON.stringify(githubState)).toEqual({ ok: false, status: 409, why: 'github', error: toGitHub })
    }
    // A record of a read that found nothing is no carry: the watch reads a GitHub Job's Run from its start
    const unread = { ...done, runs: done.runs.map((r) => ({ ...r, githubState: { log: [], seq: 0, lastReadError: { kind: 'auth', since: NOW } } })) }
    expect(planRevision(unread, b, 'x', 'person', LATER)).toMatchObject({ ok: true })
    // A failed or blocked Task never moved on: it is taken from a merged Run as tasks-repair takes it
    for (const status of ['failed', 'blocked'] as const)
      expect(planRevision(withTask(merged, b, { status }), b, 'x', 'person', LATER), status).toMatchObject({ ok: true })
    // While a lifecycle Task carries the Run, none is taken
    const carrying = { ...withTask(done, b, { status: 'failed' }), tasks: [...withTask(done, b, { status: 'failed' }).tasks, { ...lifecycle, status: 'pending' as const }] }
    expect(planRevision(carrying, b, 'x', 'person', LATER)).toEqual({
      ok: false,
      status: 409,
      why: 'github',
      error: `run ${runId} is carried through GitHub now (its lifecycle Task tL is open): no Task of it can be revised until that ends`
    })
  })

  it('refuses when the folder its next attempt works in is gone: the Run’s worktree, or the Job’s folder', () => {
    const { s, a } = seeded()
    expect(planRevision(s, a, 'x', 'person', LATER, { folderExists: () => false })).toEqual({ ok: false, status: 409, why: 'folder-gone', error: 'the folder its next attempt works in is gone: D:/p' })
    const rooted = { ...s, runs: s.runs.map((r) => ({ ...r, worktree: 'D:/wt/run' })) }
    const seen: string[] = []
    planned(planRevision(rooted, a, 'x', 'person', LATER, { folderExists: (p) => (seen.push(p), true) }))
    expect(seen).toEqual(['D:/wt/run'])
  })

  // Fix round 1, Important 1: a revision nobody would place would sit at ready in a Run that reads as running
  describe('who places the next attempt', () => {
    const waits = (taskId: string, runId: string) =>
      `task ${taskId} would wait for a driver: run ${runId}'s coordinator is not running; restart it from the Jobs list, or, for a run-create run whose session is gone, run \`astera check --run ${runId}\` from a live session, then revise`
    const gone = () => false
    const up = () => true
    /** seeded()'s Run and Job changed by `run` and `job`. */
    const driven = (run: Partial<OrchState['runs'][number]>, job: Partial<OrchState['jobs'][number]> = {}) => {
      const x = seeded()
      return { ...x, s: { ...x.s, runs: x.s.runs.map((r) => ({ ...r, ...run })), jobs: x.s.jobs.map((j) => ({ ...j, ...job })) } }
    }

    it('refuses a Task the coordinator places, in a Run whose Astera-started coordinator ended or is being stopped, whatever its status', () => {
      // The exit release emptied the slot
      const ended = driven({}, { coordinatorAccountId: 'accC' })
      for (const status of ['completed', 'failed', 'blocked'] as const)
        expect(planRevision(withTask(ended.s, ended.a, { status }), ended.a, 'x', 'person', LATER, { sessionAlive: up }), status).toEqual({
          ok: false,
          status: 409,
          why: 'nobody',
          error: waits(ended.a, ended.runId)
        })
      // Still in its slot, but not running any more, or on its way out
      const dead = driven({ coordinatorSessionId: 'coord' }, { coordinatorAccountId: 'accC' })
      expect(planRevision(dead.s, dead.a, 'x', 'person', LATER, { sessionAlive: gone })).toEqual({ ok: false, status: 409, why: 'nobody', error: waits(dead.a, dead.runId) })
      const stopping = driven({ coordinatorSessionId: 'coord', coordinatorStopPending: NOW }, { coordinatorAccountId: 'accC' })
      expect(planRevision(stopping.s, stopping.a, 'x', 'person', LATER, { sessionAlive: up })).toEqual({ ok: false, status: 409, why: 'nobody', error: waits(stopping.a, stopping.runId) })
    })

    it('refuses in a run-create Run whose outside session is gone', () => {
      const outside = driven({ externalCoordinatorSessionId: 'drv' })
      const asked: string[] = []
      const r = planRevision(outside.s, outside.a, 'x', 'person', LATER, { sessionAlive: (id) => (asked.push(id), false) })
      expect(r).toEqual({ ok: false, status: 409, why: 'nobody', error: waits(outside.a, outside.runId) })
      expect(asked).toEqual(['drv'])
    })

    // The controller's ruling on the fix round's concern: a Run that never had a driver is the person's
    it('takes a Task of a Run a person made from their own shell, whatever its status, its next attempt theirs to place by hand', () => {
      const person = seeded()
      for (const status of ['completed', 'failed', 'blocked'] as const) {
        const r = planRevision(withTask(person.s, person.a, { status }), person.a, 'x', 'person', LATER, { sessionAlive: gone })
        expect(r, status).toMatchObject({ ok: true, byHand: true })
      }
      // Any other placement is someone else's, so the plan says nothing of a hand
      const alive = driven({ coordinatorSessionId: 'coord' }, { coordinatorAccountId: 'accC' })
      const auto = driven({}, { autoDispatch: true })
      for (const [s, a, sessionAlive] of [
        [alive.s, alive.a, up],
        [withTask(person.s, person.a, { hostPlaced: true }), person.a, gone],
        [auto.s, auto.a, gone]
      ] as const) {
        const r = planRevision(s, a, 'x', 'person', LATER, { sessionAlive })
        expect(r).toMatchObject({ ok: true })
        expect(r).not.toHaveProperty('byHand')
      }
    })

    it('takes it while the driver runs or is being started, for a Task Astera places, and in a Run Astera drives', () => {
      const alive = driven({ coordinatorSessionId: 'coord' }, { coordinatorAccountId: 'accC' })
      expect(planRevision(alive.s, alive.a, 'x', 'person', LATER, { sessionAlive: (id) => id === 'coord' })).toMatchObject({ ok: true })
      const outside = driven({ externalCoordinatorSessionId: 'drv' })
      expect(planRevision(outside.s, outside.a, 'x', 'person', LATER, { sessionAlive: (id) => id === 'drv' })).toMatchObject({ ok: true })
      // A start of its coordinator in flight: the coordinator it starts places it
      const starting = driven({ coordinatorStartingAt: LATER }, { coordinatorAccountId: 'accC' })
      expect(planRevision(starting.s, starting.a, 'x', 'person', LATER, { sessionAlive: gone })).toMatchObject({ ok: true })
      // A delegated Task: Astera places it whoever drives the Run, and whether anyone does
      const nobody = seeded()
      expect(planRevision(withTask(nobody.s, nobody.a, { hostPlaced: true }), nobody.a, 'x', 'person', LATER, { sessionAlive: gone })).toMatchObject({ ok: true })
      // A Run Astera drives: the Job's autoDispatch, or the Run's own
      for (const auto of [driven({}, { autoDispatch: true }), driven({ autoDispatch: true })])
        expect(planRevision(auto.s, auto.a, 'x', 'person', LATER, { sessionAlive: gone })).toMatchObject({ ok: true })
    })
  })

  it('reopens a run-create Run whose one delegated Task completed: its end comes undone at the commit and the next attempt is placed', () => {
    // A run-create Run: driven by the session that made it, no worktree, so a delegated Task works in its current root
    const job = unwrap<{ id: string }>(createJob(emptyState(), { objective: 'o', cwd: 'D:/p' }, NOW) as never)
    const run = unwrap<{ id: string }>(startJobRun(job.state, job.value.id, NOW) as never)
    const runId = run.value.id
    const coordinated = { ...run.state, runs: run.state.runs.map((r) => ({ ...r, coordinatorSessionId: 'coord' })) }
    const made = unwrap<{ id: string }>(createTask(coordinated, { runId, title: 'A', spec: 'do A', deps: [], accountIds: ['acc1'] }, NOW) as never)
    const id = made.value.id
    const delegated = withTask(made.state, id, { hostPlaced: true })
    // The Host's commit of its worker_done stamps the Run's end
    const ended = stampRunEnds(delegated, attempt(delegated, id, 'w1', 'I did A.').state, NOW)
    expect(ended.runs[0].endedAt).toBe(NOW)
    const seen: string[] = []
    const next = planned(planRevision(ended, id, 'Rename it.', 'coord', LATER, { folderExists: (p) => (seen.push(p), true) }))
    // The folder asked about is the one the loop places it in: the current root, the Job's folder
    expect(seen).toEqual(['D:/p'])
    expect(worksInCurrentRoot(next, id)).toBe(true)
    // The Host's commit of the revision stamps the end from its Tasks again: the Run runs
    const committed = stampRunEnds(ended, next, LATER)
    expect(committed.runs[0]).not.toHaveProperty('endedAt')
    expect(outcomeOf(committed, runId)).toBe('running')
    expect(slotsToFill(committed)).toEqual([{ runId, taskId: id, accountIds: ['acc1'] }])
    expect(unwrap<Dispatch>(openDispatch(committed, { ...ARGS, taskId: id, sessionId: 'w2' }, LATER) as never).value.revision).toBe(2)
  })

  it('allows five revisions and refuses the sixth', () => {
    let { s, a } = seeded()
    for (let n = 2; n <= MAX_REVISIONS + 1; n++) {
      s = planned(planRevision(s, a, `change ${n}`, 'person', LATER))
      expect(taskOf(s, a).revision).toBe(n)
      s = attempt(s, a, `w${n}`, `report ${n}`).state
    }
    expect(taskOf(s, a).revisionRequests).toHaveLength(MAX_REVISIONS)
    expect(planRevision(s, a, 'once more', 'person', LATER)).toEqual({ ok: false, status: 409, why: 'no-more', error: 'this Task has had 5 revisions' })
  })

  it('keeps the key on the request it made', () => {
    const { s, a } = seeded()
    expect(taskOf(planned(planRevision(s, a, 'x', 'person', LATER, { key: 'k-1' })), a).revisionRequests).toEqual([{ revision: 2, instruction: 'x', by: 'person', at: LATER, key: 'k-1' }])
  })

  it('refuses an empty or overlong instruction, an unknown Task, a plan’s Task, a lifecycle Task and one never attempted', () => {
    const { s, a, b } = seeded()
    expect(planRevision(s, a, '  ', 'person', LATER)).toMatchObject({ ok: false, status: 400 })
    expect(planRevision(s, a, 'x'.repeat(20_001), 'person', LATER)).toMatchObject({ ok: false, status: 400 })
    expect(planRevision(s, 'nope', 'x', 'person', LATER)).toMatchObject({ ok: false, status: 400, error: 'unknown task: nope' })
    const plan: Task = { ...taskOf(s, a), id: 'tP', runId: undefined, jobId: s.jobs[0].id }
    expect(planRevision({ ...s, tasks: [...s.tasks, plan] }, 'tP', 'x', 'person', LATER)).toMatchObject({ ok: false, status: 409 })
    expect(planRevision(withTask(s, a, { kind: 'lifecycle' }), a, 'x', 'person', LATER)).toMatchObject({ ok: false, status: 409 })
    expect(planRevision(withTask(s, b, { status: 'failed' }), b, 'x', 'person', LATER)).toEqual({ ok: false, status: 409, why: 'not-over', error: `task ${b} has no attempt to revise` })
    // A cancelled Task stays cancelled: a revision does not bring it back
    const cancelled = withTask(s, a, { status: 'failed', cancelled: { by: 'person', at: NOW, confirmed: true } })
    expect(planRevision(cancelled, a, 'x', 'person', LATER)).toEqual({ ok: false, status: 409, why: 'cancelled', error: `task ${a} was cancelled` })
  })
})

// The controller's rulings round, C4: a revision starts a fresh convergence budget, as a new Task would
describe('a revision starts a fresh convergence budget', () => {
  const failedRound: CheckResult[] = [{ configId: 'c1', name: 'c1', status: 'failed', exitCode: 1 }]
  const REPAIR = { kind: 'fresh' as const, cwd: 'D:/p', provider: 'codex' as const, accountId: 'acc1' }
  const HOUR = '2026-12-10T02:00:00.000Z'

  it('revision 2 after an exhausted revision 1 has no repair, no review round and no clock of revision 1’s', () => {
    // One repair, one review round and 30 minutes
    const job = unwrap<{ id: string }>(
      createJob(emptyState(), { objective: 'o', cwd: 'D:/p', convergence: { maxFixAttempts: 1, maxReviewRounds: 1, maxTotalMinutes: 30 } }, NOW) as never
    )
    const run = unwrap<{ id: string }>(startJobRun(job.state, job.value.id, NOW) as never)
    const made = unwrap<{ id: string }>(createTask(run.state, { runId: run.value.id, title: 'A', spec: 'do A', deps: [], accountIds: ['acc1'], validateConfigIds: ['c1'] }, NOW) as never)
    const id = made.value.id
    let s = attempt(made.state, id, 'w1', 'I did A.').state
    expect(taskOf(s, id)).toMatchObject({ status: 'validating', convergenceStartedAt: NOW })
    // The first failure opens the one repair, the second is past the budget
    s = unwrap(applyValidationResult(s, { taskId: id, results: failedRound, repair: REPAIR }, NOW) as never).state
    const repair = s.dispatches.find((d) => d.repair !== undefined)!
    s = unwrap(applyWorkerDone(s, { taskId: id, dispatchId: repair.id, outcome: 'succeeded', subject: 's', body: 'fixed' }, NOW) as never).state
    s = unwrap(applyValidationResult(s, { taskId: id, results: failedRound, repair: REPAIR }, NOW) as never).state
    expect(taskOf(s, id).status).toBe('blocked')
    expect(s.gates.at(-1)).toMatchObject({ kind: 'convergence-exhausted', status: 'open' })
    // and a review round of revision 1 is spent
    s = { ...s, dispatches: [...s.dispatches, { ...s.dispatches[0], id: 'd_review', review: true, outcome: 'failed' as const }] }
    const policy = policyOf(s, taskOf(s, id))!
    expect(repairCountOf(s, id)).toBe(1)
    expect(reviewRoundOf(s, id)).toBe(1)
    expect(timeBudgetExceeded(taskOf(s, id), policy, Date.parse(HOUR))).toBe(true)

    const revised = planned(planRevision(s, id, 'Narrow it down.', 'person', HOUR))
    const t = taskOf(revised, id)
    expect(t).not.toHaveProperty('convergenceStartedAt')
    expect(t.consecutiveFailures).toBe(0)
    expect(repairCountOf(revised, id)).toBe(0)
    expect(reviewRoundOf(revised, id)).toBe(0)
    expect(timeBudgetExceeded(t, policy, Date.parse(HOUR))).toBe(false)
    // Its first failure opens a repair of revision 2, not the exhausted question again
    const worked = attempt(revised, id, 'w2', 'revision two', 'succeeded', { at: HOUR }).state
    expect(taskOf(worked, id)).toMatchObject({ status: 'validating', convergenceStartedAt: HOUR })
    const failed = unwrap<Task>(applyValidationResult(worked, { taskId: id, results: failedRound, repair: REPAIR }, HOUR) as never)
    expect(failed.value.status).not.toBe('blocked')
    expect(failed.state.dispatches.filter((d) => d.repair !== undefined && d.revision === 2)).toHaveLength(1)
    expect(failed.state.gates.filter((g) => g.status === 'open')).toEqual([])
    expect(repairCountOf(failed.state, id)).toBe(1)
  })
})

describe('reviewRevisionOf', () => {
  it('is nothing on revision 1, and on a revision every request so far, the latest last, with the acceptance criteria', () => {
    const { s, a } = seeded({ a: { acceptanceCriteria: ['the flag is --verbose', 'the docs say so'] } })
    expect(reviewRevisionOf(taskOf(s, a))).toBeUndefined()
    const r2 = planned(planRevision(s, a, 'Rename the flag.', 'person', LATER))
    const r3 = planned(planRevision(attempt(r2, a, 'w2', 'renamed').state, a, 'Now the docs.', 'coord', LATER))
    expect(reviewRevisionOf(taskOf(r3, a))).toEqual({
      revision: 3,
      requests: [
        { revision: 2, instruction: 'Rename the flag.' },
        { revision: 3, instruction: 'Now the docs.' }
      ],
      acceptanceCriteria: ['the flag is --verbose', 'the docs say so']
    })
    const plain = seeded()
    const bare = planned(planRevision(plain.s, plain.a, 'x', 'person', LATER))
    expect(reviewRevisionOf(taskOf(bare, plain.a))).toEqual({ revision: 2, requests: [{ revision: 2, instruction: 'x' }] })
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
