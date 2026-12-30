import { describe, expect, it } from 'vitest'
import { absPath } from '../testPaths'
import { planRecheck, type RecheckWhy } from './recheck'
import { planRevision, type ReviseWhy } from './revise'
import { emptyState, type OrchState } from './state'
import { taskNext } from './taskNext'
import type { Dispatch, Job, JobRun, Task } from './types'

const AT = '2026-12-30T01:00:00.000Z'
const NOW = '2026-12-30T05:41:00.000Z'
const PROJECT = absPath('shop')
const TREE = absPath('shop-wt')

const attempt = (o: Partial<Dispatch> = {}): Dispatch =>
  ({ id: 'd1', taskId: 't1', provider: 'claude', accountId: 'acc', sessionId: 's1', cwd: TREE, specPath: '', startedAt: AT, outcome: 'succeeded', endedAt: AT, ...o }) as unknown as Dispatch
const task = (o: Partial<Task> = {}): Task =>
  ({ id: 't1', runId: 'r1', jobId: 'j1', title: 'Sort the results', spec: 's', deps: [], status: 'completed', consecutiveFailures: 0, validateConfigIds: ['seed:npm:test'], createdAt: AT, updatedAt: AT, ...o }) as Task

/** A finished Task of a Run that Astera drives, in a worktree of its own, with a check. */
function state(o: { task?: Partial<Task>; run?: Partial<JobRun>; job?: Partial<Job>; tasks?: Task[]; dispatches?: Dispatch[] } = {}): OrchState {
  return {
    ...emptyState(),
    jobs: [{ id: 'j1', objective: 'o', cwd: PROJECT, createdAt: AT, autoDispatch: true, ...o.job }],
    runs: [{ id: 'r1', jobId: 'j1', ordinal: 1, createdAt: AT, endedAt: AT, worktree: TREE, ...o.run }],
    tasks: [task(o.task), ...(o.tasks ?? [])],
    dispatches: o.dispatches ?? [attempt()]
  } as unknown as OrchState
}
const at = { folderExists: (): boolean => true, sessionAlive: (): boolean => true }
const requests = [2, 3, 4, 5, 6].map((revision) => ({ revision, instruction: 'more', by: 'person', at: AT }))
const elsewhere = { runtimeId: 'rt', runtimeName: 'build-box' }

// What a person may do with a Task now, and what each command says of it when it may not
const TABLE: { of: string; s: OrchState; ask: true | ReviseWhy; recheck: true | RecheckWhy; o?: Partial<typeof at> }[] = [
  { of: 'one that passed', s: state(), ask: true, recheck: true },
  { of: 'one that failed', s: state({ task: { status: 'failed' } }), ask: true, recheck: true },
  { of: 'one that waits for an answer', s: state({ task: { status: 'blocked' } }), ask: true, recheck: 'not-over' },
  { of: 'one that is worked on', s: state({ task: { status: 'dispatched' }, dispatches: [attempt({ outcome: undefined, endedAt: undefined })] }), ask: 'not-over', recheck: 'not-over' },
  { of: 'one whose attempt is open yet', s: state({ task: { status: 'failed' }, dispatches: [attempt({ outcome: undefined, endedAt: undefined })] }), ask: 'busy', recheck: 'busy' },
  { of: 'one that is checked again', s: state({ task: { recheck: { at: AT } } }), ask: 'busy', recheck: 'busy' },
  { of: 'one that was cancelled', s: state({ task: { status: 'failed', cancelled: { at: AT, by: 'person', confirmed: true } as never } }), ask: 'cancelled', recheck: true },
  { of: 'one sent back five times', s: state({ task: { revision: 6, revisionRequests: requests } }), ask: 'no-more', recheck: true },
  { of: 'one never begun', s: state({ dispatches: [] }), ask: 'not-over', recheck: 'folder-gone' },
  { of: 'one of a Run merged into the project', s: state({ run: { mergedAt: AT } }), ask: 'merged', recheck: true },
  { of: 'one of a Run carried through GitHub', s: state({ run: { githubState: { log: [], seq: 0, headSha: 'abc' } as never } }), ask: 'github', recheck: true },
  { of: 'one GitHub waits for', s: state({ tasks: [task({ id: 't9', status: 'dispatched', kind: 'lifecycle' })] }), ask: 'github', recheck: true },
  { of: 'the one Astera added for GitHub', s: state({ task: { kind: 'lifecycle' } }), ask: 'github', recheck: 'github' },
  { of: 'one another was built on', s: state({ tasks: [task({ id: 't2', deps: ['t1'], status: 'dispatched' })] }), ask: 'built-on', recheck: true },
  { of: 'one whose folder is gone', s: state(), ask: 'folder-gone', recheck: 'folder-gone', o: { folderExists: () => false } },
  { of: 'one whose coordinator is gone', s: state({ job: { autoDispatch: undefined, coordinatorAccountId: 'acc' }, run: { coordinatorSessionId: 'c1' } }), ask: 'nobody', recheck: true, o: { sessionAlive: () => false } },
  { of: 'one without checks', s: state({ task: { validateConfigIds: undefined } }), ask: true, recheck: 'no-checks' },
  { of: 'one worked on another computer', s: state({ task: { placement: elsewhere as never } }), ask: true, recheck: 'elsewhere' }
]

describe('taskNext says what the commands would answer', () => {
  it.each(TABLE)('$of', ({ s, ask, recheck, o }) => {
    const is = { ...at, ...o }
    expect(taskNext(s, 't1', NOW, is)).toEqual({ ask, recheck })
    expect(planRevision(s, 't1', 'x', 'person', NOW, is)).toMatchObject(ask === true ? { ok: true } : { ok: false, status: 409, why: ask })
    expect(planRecheck(s, 't1', NOW, is)).toMatchObject(recheck === true ? { ok: true } : { ok: false, why: recheck })
  })
  it('has every reason once at least', () => {
    const asks: Record<ReviseWhy, true> = { merged: true, github: true, 'built-on': true, 'folder-gone': true, nobody: true, 'not-over': true, busy: true, cancelled: true, 'no-more': true }
    const rechecks: Record<RecheckWhy, true> = { 'not-over': true, busy: true, 'no-checks': true, 'folder-gone': true, elsewhere: true, github: true }
    expect(new Set(TABLE.map((r) => r.ask))).toEqual(new Set([true, ...Object.keys(asks)]))
    expect(new Set(TABLE.map((r) => r.recheck))).toEqual(new Set([true, ...Object.keys(rechecks)]))
  })
  it('says of one whose next attempt a person would have to start at the computer that nobody would', () => {
    const s = state({ job: { autoDispatch: undefined } })
    expect(planRevision(s, 't1', 'x', 'person', NOW, at)).toMatchObject({ ok: true, byHand: true })
    expect(taskNext(s, 't1', NOW, at)).toEqual({ ask: 'nobody', recheck: true })
  })
  it('of a Task that is not there, neither', () => {
    expect(taskNext(state(), 'none', NOW, at)).toEqual({ ask: 'not-over', recheck: 'not-over' })
  })
})
