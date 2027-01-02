import { describe, expect, it } from 'vitest'
import { emptyState, type OrchState } from '../core/orchestration/state'
import type { Dispatch, FolderState, JobRun, Task } from '../core/orchestration/types'
import { absPath } from '../core/testPaths'
import { createSinceChecks } from './sinceChecks'

const MIN = 60_000
const at = (minute: number): string => new Date(Date.UTC(2026, 11, 30, 1, minute)).toISOString()
const tree = (n: number): string => absPath(`shop-${n}`)
const CHECKED: FolderState = { head: 'aaa', clean: true }
const MOVED: FolderState = { head: 'bbb', clean: true }

/** Finished Runs, each of a Task checked in a worktree of its own; run `n` ended at minute `n`. */
function finished(ns: number[], o: { run?: Partial<JobRun>; task?: Partial<Task>; cwd?: string } = {}): OrchState {
  return {
    ...emptyState(),
    jobs: [{ id: 'j', objective: 'o', cwd: absPath('shop'), createdAt: at(0) }],
    runs: ns.map((n) => ({ id: `r${n}`, jobId: 'j', ordinal: n, createdAt: at(0), worktree: o.cwd ?? tree(n), endedAt: at(n), ...o.run })),
    tasks: ns.map((n) => ({ id: `t${n}`, runId: `r${n}`, title: 't', spec: '', deps: [], status: 'completed', consecutiveFailures: 0, checked: CHECKED, checks: [{ configId: 'c', name: 'c', status: 'passed', endedAt: at(n) }], createdAt: at(0), updatedAt: at(n), ...o.task })),
    dispatches: ns.map((n) => ({ id: `d${n}`, taskId: `t${n}`, provider: 'claude', accountId: 'a', sessionId: 's', cwd: o.cwd ?? tree(n), specPath: '', startedAt: at(0), endedAt: at(n), outcome: 'succeeded' }) as unknown as Dispatch)
  } as unknown as OrchState
}
const runsOf = (s: OrchState): Set<string> => new Set(s.runs.map((r) => r.id))

/** Its reads, each answered when the test says. */
function reader(o: { answer?: (folder: string) => FolderState | null } = {}) {
  let now = Date.parse(at(59))
  const asked: string[] = []
  const logged: string[] = []
  const open: ((s: FolderState | null) => void)[] = []
  const since = createSinceChecks({
    read: (folder) => {
      asked.push(folder)
      return o.answer ? Promise.resolve(o.answer(folder)) : new Promise((r) => open.push(r))
    },
    now: () => now,
    log: (m) => logged.push(m)
  })
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 100; i++) await Promise.resolve()
  }
  /** The Run of `finished([1])` with its checks run again, over at this moment, on `checked`. */
  const rechecked = (checked: FolderState): OrchState => finished([1], { task: { checked, checks: [{ configId: 'c', name: 'c', status: 'passed', endedAt: new Date(now).toISOString() }] } })
  return { asked, logged, since, settle, rechecked, pass: (ms: number) => (now += ms), answer: async (s: FolderState | null) => (await settle(), open.shift()!(s), settle()), of: (s: OrchState) => [...since.of(s, runsOf(s))].sort() }
}

describe('createSinceChecks', () => {
  it('a list never waits for git: it says what is known, and the next one what was read', async () => {
    const x = reader()
    const s = finished([1])
    expect(x.of(s)).toEqual([])
    await x.answer(MOVED)
    expect(x.of(s)).toEqual(['t1'])
  })
  it('of a folder where nothing changed it says nothing', async () => {
    const x = reader({ answer: () => CHECKED })
    x.of(finished([1]))
    await x.settle()
    expect(x.of(finished([1]))).toEqual([])
  })
  it('reads each folder once a minute at most, and only when asked', async () => {
    const x = reader({ answer: () => MOVED })
    const s = finished([1])
    x.of(s)
    await x.settle()
    x.pass(MIN - 1)
    x.of(s)
    await x.settle()
    expect(x.asked).toEqual([tree(1)])
    x.pass(5 * MIN)
    await x.settle()
    expect(x.asked).toEqual([tree(1)])
    // What it knew stands until it is read again
    expect(x.of(s)).toEqual(['t1'])
    await x.settle()
    expect(x.asked).toEqual([tree(1), tree(1)])
  })
  it('reads the newest 20 finished Runs that have a folder of their own, one after another', async () => {
    const x = reader()
    const s = finished(Array.from({ length: 30 }, (_, i) => i + 1))
    // The five newest worked in the project's folder, which is not judged, and take no place from the others
    const own = { ...s, dispatches: s.dispatches.map((d) => (Number(d.taskId.slice(1)) > 25 ? { ...d, cwd: absPath('shop') } : d)) }
    x.of(own)
    await x.settle()
    expect(x.asked).toEqual([tree(25)])
    for (let i = 0; i < 20; i++) await x.answer(CHECKED)
    expect(x.asked).toEqual(Array.from({ length: 20 }, (_, i) => tree(25 - i)))
  })
  it('a folder that has not answered is not asked again, and one git cannot tell of is asked a minute later', async () => {
    const x = reader()
    const s = finished([1])
    x.of(s)
    x.pass(5 * MIN)
    x.of(s)
    await x.settle()
    expect(x.asked).toHaveLength(1)
    await x.answer(null)
    expect(x.of(s)).toEqual([])
    await x.settle()
    expect(x.asked).toHaveLength(1)
    x.pass(MIN)
    x.of(s)
    await x.settle()
    expect(x.asked).toHaveLength(2)
  })
  it('what a folder said before the checks ran again is not said of them, and it is read again without the wait', async () => {
    const x = reader()
    x.of(finished([1]))
    await x.answer(CHECKED)
    x.pass(20_000)
    const s = x.rechecked(MOVED)
    expect(x.of(s)).toEqual([])
    await x.settle()
    expect(x.asked).toHaveLength(2)
    await x.answer(MOVED)
    expect(x.of(s)).toEqual([])
    await x.settle()
    expect(x.asked).toHaveLength(2)
  })
  it('nor is what a read says that was under way as they ended', async () => {
    const x = reader()
    x.of(finished([1]))
    await x.settle()
    x.pass(1_000)
    const s = x.rechecked(MOVED)
    await x.answer(CHECKED)
    expect(x.of(s)).toEqual([])
    await x.answer({ head: 'ccc', clean: true })
    expect(x.of(s)).toEqual(['t1'])
  })
  it('two Tasks of one folder are one read', async () => {
    const x = reader({ answer: () => MOVED })
    const s = finished([1, 2], { cwd: tree(9), run: { id: 'r1' } })
    // One Run, the second Task built on the first and begun before the first was checked
    const one = { ...s, runs: [s.runs[0]], tasks: s.tasks.map((t) => ({ ...t, runId: 'r1', deps: t.id === 't2' ? ['t1'] : [] })) }
    x.of(one)
    await x.settle()
    expect(x.asked).toEqual([tree(9)])
    expect(x.of(one)).toEqual(['t1', 't2'])
  })
  it('compares a folder a later attempt began in with what that one found, without git', () => {
    const x = reader()
    const s = finished([1])
    const next = { ...s.dispatches[0], id: 'd2', taskId: 't2', startedAt: at(2), git: { repo: '', base: 'ccc' } } as unknown as Dispatch
    const two = { ...s, tasks: [...s.tasks, { ...s.tasks[0], id: 't2', deps: ['t1'], checked: undefined }], dispatches: [...s.dispatches, next] }
    expect(x.of(two)).toEqual(['t1'])
    expect(x.asked).toEqual([])
  })
  it('asks nothing of a Run that goes on, nor of one the asker does not see', () => {
    const x = reader()
    x.of(finished([1], { run: { endedAt: undefined } }))
    x.since.of(finished([1]), new Set())
    expect(x.asked).toEqual([])
  })
  it('a read that breaks is written down, and the next folder is read', async () => {
    const asked: string[] = []
    const logged: string[] = []
    const since = createSinceChecks({ read: async (f) => { asked.push(f); throw new Error('no git') }, now: () => 0, log: (m) => logged.push(m) })
    const s = finished([1, 2])
    since.of(s, runsOf(s))
    for (let i = 0; i < 100; i++) await Promise.resolve()
    expect(asked).toEqual([tree(2), tree(1)])
    expect(logged).toEqual([expect.stringContaining('no git'), expect.stringContaining('no git')])
  })
})
