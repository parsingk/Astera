import { describe, it, expect } from 'vitest'
import { changedSince, sinceChecks } from './checkedCommit'
import { emptyState, type OrchState } from './state'
import type { Dispatch, JobRun, Task } from './types'

const PROJECT = '/work/shop'
const TREE = '/trees/shop-fix'
const at = (minute: number): string => `2026-12-30T05:${String(minute).padStart(2, '0')}:00.000Z`

const task = (o: Partial<Task> = {}): Task =>
  ({ id: 'tsk_1', runId: 'run_1', title: 't', spec: 's', deps: [], status: 'completed', consecutiveFailures: 0, createdAt: at(0), updatedAt: at(0),
    checks: [{ configId: 'c1', name: 'types', status: 'passed', endedAt: at(9) }, { configId: 'c2', name: 'unit', status: 'passed', endedAt: at(10) }],
    checked: { head: 'aaa', clean: true }, ...o }) as Task
const attempt = (o: Partial<Dispatch> = {}): Dispatch =>
  ({ id: 'dsp_1', taskId: 'tsk_1', provider: 'claude', accountId: 'a', sessionId: 's', cwd: TREE, specPath: '', startedAt: at(1), endedAt: at(8), outcome: 'succeeded', workerState: 'stopped', retained: false, git: { base: 'aa0', head: 'aaa' }, ...o }) as Dispatch
const state = (dispatches: Dispatch[], o: { tasks?: Task[]; run?: Partial<JobRun> } = {}): OrchState => ({
  ...emptyState(),
  jobs: [{ id: 'job_1', cwd: PROJECT } as OrchState['jobs'][number]],
  runs: [{ id: 'run_1', jobId: 'job_1', ...o.run } as JobRun, { id: 'run_2', jobId: 'job_1' } as JobRun],
  tasks: o.tasks ?? [task(), task({ id: 'tsk_2' }), task({ id: 'tsk_other', runId: 'run_2' })],
  dispatches
})
const CHECKED = { head: 'aaa', clean: true }

describe('sinceChecks: where the folder a Task was checked in may be compared', () => {
  it('reads a worktree of the Task, and one of its Run', () => {
    expect(sinceChecks(state([attempt()]), task())).toEqual({ checked: CHECKED, at: { folder: TREE } })
    expect(sinceChecks(state([attempt()], { run: { worktree: TREE } }), task())).toEqual({ checked: CHECKED, at: { folder: TREE } })
  })

  it('never judges the project’s own folder', () => {
    expect(sinceChecks(state([attempt({ cwd: PROJECT })]), task())).toBeNull()
    expect(sinceChecks(state([attempt({ cwd: `${PROJECT}/` })]), task())).toBeNull()
  })

  it('compares a folder the next attempt began in as that attempt found it, another Task’s too', () => {
    const next = attempt({ id: 'dsp_2', taskId: 'tsk_2', startedAt: at(12), git: { base: 'bbb', head: 'ccc' } })
    const later = attempt({ id: 'dsp_3', taskId: 'tsk_2', startedAt: at(20), git: { base: 'ddd' } })
    expect(sinceChecks(state([later, attempt(), next]), task())).toEqual({ checked: CHECKED, at: { head: 'bbb' } })
    // It recorded no commit: nothing can be said of the folder before it
    expect(sinceChecks(state([attempt(), { ...next, git: undefined }]), task())).toBeNull()
  })

  it('goes on reading the folder past an attempt that began before the checks ended, a review, or one elsewhere', () => {
    const during = attempt({ id: 'dsp_2', taskId: 'tsk_2', startedAt: at(9), git: { base: 'bbb' } })
    const review = attempt({ id: 'dsp_3', review: true, startedAt: at(12), git: { base: 'bbb' } })
    const away = attempt({ id: 'dsp_4', taskId: 'tsk_2', startedAt: at(12), remote: {} as Dispatch['remote'] })
    const beside = attempt({ id: 'dsp_5', taskId: 'tsk_2', startedAt: at(12), cwd: '/trees/other' })
    expect(sinceChecks(state([attempt(), during, review, away, beside]), task())).toEqual({ checked: CHECKED, at: { folder: TREE } })
  })

  it('says nothing of a folder another Run was given since', () => {
    expect(sinceChecks(state([attempt(), attempt({ id: 'dsp_2', taskId: 'tsk_other', startedAt: at(12), git: { base: 'bbb' } })]), task())).toBeNull()
  })

  it('says nothing of a folder Astera may have merged other work of the Run into', () => {
    const run = { worktree: TREE }
    const beside = attempt({ id: 'dsp_2', taskId: 'tsk_2', startedAt: at(2), cwd: '/trees/other' })
    const away = attempt({ id: 'dsp_2', taskId: 'tsk_2', startedAt: at(2), cwd: TREE, remote: {} as Dispatch['remote'] })
    for (const other of [beside, away]) expect(sinceChecks(state([attempt(), other], { run }), task())).toBeNull()
    // Begun by a third Task, which brought it in
    const third = attempt({ id: 'dsp_3', taskId: 'tsk_3', startedAt: at(12), git: { base: 'bbb' } })
    const tasks = [task(), task({ id: 'tsk_2' }), task({ id: 'tsk_3', deps: ['tsk_1', 'tsk_2'] })]
    expect(sinceChecks(state([attempt(), beside, third], { tasks }), task())).toBeNull()
    // The third is built on both, so they were in before it was checked
    const checks = [{ configId: 'c1', name: 'unit', status: 'passed' as const, endedAt: at(20) }]
    expect(sinceChecks(state([attempt(), beside, third], { tasks, run }), { ...tasks[2], checks })).toEqual({ checked: CHECKED, at: { folder: TREE } })
  })

  it('takes the folder of the attempt that was checked, not of one begun since in another', () => {
    const retry = attempt({ id: 'dsp_2', startedAt: at(12), cwd: '/trees/again', endedAt: undefined })
    expect(sinceChecks(state([attempt(), retry]), task())).toEqual({ checked: CHECKED, at: { folder: TREE } })
  })

  it('says nothing without a record, a check that ran, or an attempt here', () => {
    expect(sinceChecks(state([attempt()]), task({ checked: undefined }))).toBeNull()
    expect(sinceChecks(state([attempt()]), task({ checks: [{ configId: 'c', name: 'c', status: 'not-run' }] }))).toBeNull()
    expect(sinceChecks(state([attempt({ remote: {} as Dispatch['remote'] })]), task())).toBeNull()
    expect(sinceChecks(state([]), task())).toBeNull()
  })
})

describe('changedSince', () => {
  it('is another commit, or a folder that was clean and is not now', () => {
    expect(changedSince({ head: 'a', clean: true }, { head: 'b', clean: true })).toBe(true)
    expect(changedSince({ head: 'a', clean: false }, { head: 'b' })).toBe(true)
    expect(changedSince({ head: 'a', clean: true }, { head: 'a', clean: false })).toBe(true)
  })
  it('is not said of edits that were there at the check, or that git could not tell of', () => {
    expect(changedSince({ head: 'a', clean: false }, { head: 'a', clean: false })).toBe(false)
    expect(changedSince({ head: 'a', clean: false }, { head: 'a', clean: true })).toBe(false)
    expect(changedSince({ head: 'a', clean: null }, { head: 'a', clean: false })).toBe(false)
    expect(changedSince({ head: 'a', clean: true }, { head: 'a', clean: null })).toBe(false)
    expect(changedSince({ head: 'a', clean: true }, { head: 'a' })).toBe(false)
  })
})
