import { describe, expect, it } from 'vitest'
import { absPath } from '../testPaths'
import { completionViewOf } from './completionView'
import { emptyState, type OrchState } from './state'
import type { CheckResult, Dispatch, FolderState, Task } from './types'

const CREATED = '2026-12-30T01:00:00.000Z'
const NOW = '2026-12-30T05:41:00.000Z'
const TREE = absPath('shop-wt')
const PASSED: CheckResult = { configId: 'c', name: 'Test', status: 'passed', tests: { passed: 12, failed: 0, skipped: 0 }, endedAt: CREATED }

const state = (o: Partial<Task> = {}): OrchState =>
  ({
    ...emptyState(),
    jobs: [{ id: 'j1', objective: 'o', cwd: absPath('shop'), createdAt: CREATED }],
    runs: [{ id: 'r1', jobId: 'j1', ordinal: 1, createdAt: CREATED, endedAt: CREATED }],
    tasks: [{ id: 't1', runId: 'r1', title: 't', spec: '', deps: [], status: 'completed', consecutiveFailures: 0, validateConfigIds: ['c'], checks: [PASSED], checked: { head: 'aaa', clean: true }, createdAt: CREATED, updatedAt: CREATED, ...o }],
    dispatches: [{ id: 'd1', taskId: 't1', provider: 'claude', accountId: 'a', sessionId: 's', cwd: TREE, specPath: '', startedAt: CREATED, endedAt: CREATED, outcome: 'succeeded' } as unknown as Dispatch]
  }) as unknown as OrchState
const here = (at: FolderState | null = { head: 'aaa', clean: true }, exists = true) => ({ now: NOW, folderExists: () => exists, folderState: async () => at })

describe('completionViewOf', () => {
  it('names the commit the checks ran on and where their folder is now', async () => {
    expect(await completionViewOf(state(), 'r1', 't1', here())).toMatchObject({ commit: { checked: 'aaa', now: 'aaa', changed: false } })
    expect(await completionViewOf(state(), 'r1', 't1', here({ head: 'bbb', clean: true }))).toMatchObject({ commit: { checked: 'aaa', now: 'bbb', changed: true } })
  })
  it('says nothing of the commit when git cannot, and still says what the checks came to', async () => {
    const v = await completionViewOf(state(), 'r1', 't1', here(null))
    expect(v).not.toHaveProperty('commit')
    expect(v?.checks[0]).toMatchObject({ status: 'passed', tests: { passed: 12 } })
  })
  it('says that the checks can be run again exactly where the command would take it', async () => {
    expect(await completionViewOf(state(), 'r1', 't1', here())).toMatchObject({ recheckMay: true })
    expect(await completionViewOf(state(), 'r1', 't1', here(null, false))).not.toHaveProperty('recheckMay')
    const running = await completionViewOf(state({ recheck: { at: NOW } }), 'r1', 't1', here())
    expect(running).toMatchObject({ recheck: { at: NOW } })
    expect(running).not.toHaveProperty('recheckMay')
    expect(await completionViewOf(state({ recheckFailed: 'The work folder is gone' }), 'r1', 't1', here())).toMatchObject({ recheckFailed: 'The work folder is gone', recheckMay: true })
  })
  it('is there for finished work whose checks never ran, which can be run now', async () => {
    const never = { status: 'failed', checks: undefined, checked: undefined } as const
    expect(await completionViewOf(state(never), 'r1', 't1', here())).toMatchObject({ taskId: 't1', checks: [], recheckMay: true })
    expect(await completionViewOf(state({ ...never, validateConfigIds: undefined }), 'r1', 't1', here())).toBeNull()
  })
  // Another computer's: its folder is not here, and its checks are run again there
  it('of a Task another Runtime keeps, says what its record does', async () => {
    const v = await completionViewOf(state({ recheck: { at: NOW } }), 'r1', 't1')
    expect(v).toMatchObject({ recheck: { at: NOW } })
    expect(await completionViewOf(state(), 'r1', 't1')).not.toHaveProperty('recheckMay')
  })
  // The caller proves the Run is its own; a Task of another Run, and one that is not there, read the same
  it('answers nothing of another Run’s Task, nor of one that is not there', async () => {
    expect(await completionViewOf(state(), 'r2', 't1', here())).toBeNull()
    expect(await completionViewOf(state(), 'r1', 'nope', here())).toBeNull()
  })
})
