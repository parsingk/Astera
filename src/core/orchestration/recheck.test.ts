import { describe, it, expect } from 'vitest'
import { absPath } from '../testPaths'
import { applyRecheck, dropRecheck, planRecheck, withoutRechecks, type RecheckWhy } from './recheck'
import { planRevision } from './revise'
import { emptyState, leavingEnd, type OrchState } from './state'
import { repairEligibility } from './taskRepair'
import type { CheckResult, Dispatch, Task } from './types'

const CREATED = '2026-12-30T01:00:00.000Z'
const NOW = '2026-12-30T05:41:00.000Z'
const LATER = '2026-12-30T05:43:00.000Z'
const PROJECT = absPath('shop')
const TREE = absPath('shop-wt')

const there = { folderExists: () => true }
const attempt = (o: Partial<Dispatch> = {}): Dispatch =>
  ({ id: 'd1', taskId: 't1', provider: 'claude', accountId: 'acc', sessionId: 's1', cwd: TREE, specPath: '', startedAt: CREATED, outcome: 'succeeded', endedAt: CREATED, ...o }) as unknown as Dispatch

const PASSED: CheckResult = { configId: 'seed:npm:test', name: 'Test', status: 'passed', exitCode: 0, tests: { passed: 12, failed: 0, skipped: 0 }, endedAt: CREATED }

function state(o: { task?: Partial<Task>; dispatches?: Dispatch[]; more?: Partial<OrchState> } = {}): OrchState {
  const task = {
    id: 't1',
    runId: 'r1',
    jobId: 'j1',
    title: 'Sort the results',
    spec: 's',
    deps: [],
    status: 'completed',
    consecutiveFailures: 0,
    validateConfigIds: ['seed:npm:lint', 'seed:npm:test'],
    checks: [PASSED],
    checked: { head: 'aaa', clean: true },
    checkHistory: { 'seed:npm:test': ['passed'] },
    createdAt: CREATED,
    updatedAt: CREATED,
    ...o.task
  }
  return {
    ...emptyState(),
    jobs: [{ id: 'j1', objective: 'o', cwd: PROJECT, createdAt: CREATED }],
    runs: [{ id: 'r1', jobId: 'j1', ordinal: 1, createdAt: CREATED, endedAt: CREATED }],
    tasks: [task],
    dispatches: o.dispatches ?? [attempt()],
    ...o.more
  } as unknown as OrchState
}
const t1 = (s: OrchState): Task => s.tasks.find((t) => t.id === 't1')!
const without = (key: keyof Task): OrchState => {
  const s = state()
  const { [key]: _gone, ...rest } = t1(s)
  return { ...s, tasks: [rest as Task] }
}
/** The Task with a second look at its checks under way, begun at `at`. */
const looking = (at = NOW, o: Parameters<typeof state>[0] = {}): OrchState => state({ ...o, task: { ...o.task, recheck: { at } } })

describe('planRecheck', () => {
  it.each(['completed', 'failed'] as const)('takes a %s Task: marked, in the folder of its last attempt', (status) => {
    const s = state({ task: { status, recheckFailed: 'the check was stopped' }, dispatches: [attempt(), attempt({ id: 'd2', cwd: absPath('shop-wt-2'), startedAt: '2026-12-30T02:00:00.000Z' })] })
    const plan = planRecheck(s, 't1', NOW, there)
    if (!plan.ok) throw new Error(plan.error)
    expect(plan.cwd).toBe(absPath('shop-wt-2'))
    const { recheckFailed: _said, ...before } = t1(s)
    expect(t1(plan.next)).toEqual({ ...before, recheck: { at: NOW } })
    expect({ ...plan.next, tasks: [] }).toEqual({ ...s, tasks: [] })
  })

  const other = (o: Partial<Dispatch>): Dispatch => attempt({ id: 'd9', taskId: 't9', outcome: undefined, endedAt: undefined, ...o })
  const refused: [string, RecheckWhy, OrchState, boolean?][] = [
    ['a Task at work', 'not-over', state({ task: { status: 'dispatched' }, dispatches: [attempt({ outcome: undefined, endedAt: undefined })] })],
    ['a Task that waits on a person', 'not-over', state({ task: { status: 'blocked' } })],
    ['one whose checks are running again already', 'busy', looking(CREATED)],
    ['a reviewer at work in that folder', 'busy', state({ dispatches: [attempt(), attempt({ id: 'd2', review: true, outcome: undefined, endedAt: undefined })] })],
    ['another Task at work in that folder', 'busy', state({ dispatches: [attempt(), other({})] })],
    ['a Task with no checks', 'no-checks', without('validateConfigIds')],
    ['a folder that is gone', 'folder-gone', state(), false],
    ['a Task nobody worked on', 'folder-gone', state({ dispatches: [] })],
    ['work on another computer', 'elsewhere', state({ dispatches: [attempt({ remote: { computer: 'build-box' } } as never)] })],
    ['a Task placed on another computer', 'elsewhere', state({ task: { placement: { runtimeId: 'rt', accountIds: ['a'] } } as never })],
    ['the Task that carries a Run to GitHub', 'github', state({ task: { kind: 'lifecycle', validateConfigIds: ['seed:npm:test', 'github:ci'] } as never })]
  ]
  it.each(refused)('refuses %s: %s', (_name, why, s, exists = true) => {
    const plan = planRecheck(s, 't1', NOW, { folderExists: () => exists })
    expect(plan).toMatchObject({ ok: false, why })
    expect((plan as { error: string }).error).toMatch(/\S/)
  })

  it('another Task at work elsewhere is no bar', () => {
    expect(planRecheck(state({ dispatches: [attempt(), other({ cwd: PROJECT })] }), 't1', NOW, there).ok).toBe(true)
  })
})

describe('applyRecheck', () => {
  const FAILED: CheckResult = { configId: 'seed:npm:test', name: 'Test', status: 'failed', exitCode: 1, outputTail: 'boom', tests: { passed: 11, failed: 1, skipped: 0 }, endedAt: LATER }
  const LINT: CheckResult = { configId: 'seed:npm:lint', name: 'Lint', status: 'passed', exitCode: 0, outputTail: 'clean', endedAt: LATER }

  it("the Task's state does not move", () => {
    const issues = [{ id: 'rvw_1', severity: 'low', blocking: false, title: 'name', description: 'd' }]
    const s = looking(NOW, { task: { reviewIssues: issues, consecutiveFailures: 1, lastFailure: 'Lint failed', recheckFailed: 'x' } as never })
    const r = applyRecheck(s, { taskId: 't1', at: NOW, results: [LINT, FAILED], checked: { head: 'bbb', clean: true } })
    if (!r.ok) throw new Error(r.error)
    const { recheck: _over, recheckFailed: _said, ...before } = t1(s)
    const { outputTail: _dropped, ...lint } = LINT
    expect(t1(r.state)).toEqual({
      ...before,
      checks: [lint, FAILED],
      checked: { head: 'bbb', clean: true },
      checkHistory: { 'seed:npm:lint': ['passed'], 'seed:npm:test': ['passed', 'failed'] }
    })
    for (const part of ['jobs', 'runs', 'dispatches', 'gates', 'messages'] as const) expect(r.state[part], part).toBe(s[part])
  })

  it('a commit git could not tell of is not the last one', () => {
    const r = applyRecheck(looking(), { taskId: 't1', at: NOW, results: [LINT, PASSED] })
    if (!r.ok) throw new Error(r.error)
    expect(t1(r.state)).not.toHaveProperty('checked')
  })

  it('a recheck that ends after a revise records nothing', () => {
    const s = looking()
    const again = leavingEnd(t1(s), 'ready')
    expect(again).not.toHaveProperty('recheck')
    const revised: OrchState = { ...s, tasks: [{ ...again, status: 'ready' }] }
    expect(applyRecheck(revised, { taskId: 't1', at: NOW, results: [FAILED] }).ok).toBe(false)
    expect(dropRecheck(revised, { taskId: 't1', at: NOW, reason: 'x' }).ok).toBe(false)
    // The next one's results are its own
    expect(applyRecheck(looking(LATER), { taskId: 't1', at: NOW, results: [FAILED] }).ok).toBe(false)
  })
})

describe('dropRecheck', () => {
  it('leaves the results as they were, and says why in one line', () => {
    const s = looking()
    const r = dropRecheck(s, { taskId: 't1', at: NOW, reason: 'the runner\n  is gone' })
    if (!r.ok) throw new Error(r.error)
    const { recheck: _over, ...before } = t1(s)
    expect(t1(r.state)).toEqual({ ...before, recheckFailed: 'the runner is gone' })
    expect(r.state.gates).toBe(s.gates)
  })
})

describe('what else may set the Task going meanwhile', () => {
  it('neither a revision nor a repair', () => {
    expect(planRevision(looking(), 't1', 'smaller', 'person', LATER)).toMatchObject({ ok: false, status: 409 })
    expect(planRevision(state(), 't1', 'smaller', 'person', LATER).ok).toBe(true)
    const failed = looking(NOW, { task: { status: 'failed' } })
    expect(repairEligibility(failed, 't1', () => true)).toMatchObject({ ok: false, reason: 'busy' })
  })
})

describe('withoutRechecks', () => {
  it('a Host that starts drops one left over', () => {
    const s = looking()
    const { recheck: _over, ...before } = t1(s)
    expect(withoutRechecks(s).tasks).toEqual([before])
  })
  it('the same state when there is none', () => {
    const s = state()
    expect(withoutRechecks(s)).toBe(s)
  })
})
