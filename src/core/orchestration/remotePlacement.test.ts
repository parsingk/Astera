import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildIntegrationSpec, dispatchesWorkingIn, mergedEnds, pendingMerges, rememberedFolders, resultBranches, runWorktrees, startEnds } from './integrate'
import { stateFromLegacy } from './legacyState'
import { openWorkCount, roomIn, slotsToFill, slotsWithin, tasksMissingAccounts } from './schedule'
import { createJob, createTask, deleteJobs, deleteRuns, startJobRun, type OrchState } from './state'
import { OrchestrationStore, RUN_TTL_MS } from './store'
import { askedFor, ASKED_SAVED_MS, ASKED_SAVED_QUESTION_MS, awayTasks, LEASE_MS, stampRemoteWork, unheard, UNHEARD_MS, waitsOnRemotes } from './remotePlacement'
import type { Dispatch, RemoteWork, Task, TaskPlacement } from './types'

const PROJECT = '/p'
const ROOT = '/p-worktrees/run'
const KEY = `plc_${'a'.repeat(32)}`
const NOW = '2026-12-28T00:00:00.000Z'
const LATER = '2026-12-28T01:00:00.000Z'

const placement: TaskPlacement = { runtimeId: 'rt_1', accountIds: ['acc_there'], by: 'agent' }
const remote = (over: Partial<RemoteWork> = {}): RemoteWork => ({
  key: KEY, runtimeId: 'rt_1', computer: 'build-box', base: 'c'.repeat(40), phase: 'placed', ...over
})
const task = (id: string, over: Partial<Task> = {}): Task => ({
  id, runId: 'run_1', title: id, spec: 's', deps: [], status: 'ready', accountIds: ['acc_1'], consecutiveFailures: 0,
  createdAt: NOW, updatedAt: NOW, ...over
})
/** A Task placed on a remote: it has no account of this computer. */
const placedTask = (id: string, over: Partial<Task> = {}): Task => {
  const { accountIds: _none, ...rest } = task(id, over)
  return { ...rest, placement }
}
const dispatch = (id: string, over: Partial<Dispatch> = {}): Dispatch => ({
  id, taskId: 't1', accountId: 'a', provider: 'claude', sessionId: `s_${id}`, cwd: ROOT, specPath: '', startedAt: NOW,
  workerState: 'ready', retained: false, ...over
})
const ended = { outcome: 'succeeded' as const, endedAt: LATER, workerState: 'stopped' as const }
const state = (over: Partial<OrchState> = {}, run: Record<string, unknown> = {}): OrchState => ({
  ...stateFromLegacy({
    runs: [{ id: 'run_1', objective: 'o', cwd: PROJECT, createdAt: NOW, autoDispatch: true, worktree: ROOT, concurrency: 2, ...run }]
  }),
  ...over
})

describe('an attempt on another computer works in no folder here', () => {
  const s = state({
    tasks: [placedTask('t1', { status: 'dispatched' }), task('t2', { deps: ['t1'] })],
    dispatches: [dispatch('d1', { remote: remote(), accountId: '', cwd: '/p-worktrees/odd' })]
  })

  it('is nobody in the Run’s root, and no worktree of the Run', () => {
    expect(dispatchesWorkingIn(s, '/p-worktrees/odd')).toEqual([])
    expect(runWorktrees(s, 'run_1')).toEqual([ROOT])
    expect(mergedEnds(s, 'run_1')).toEqual([ROOT])
  })

  it('is no folder a later start is built on or a name is kept for', () => {
    const over: OrchState = { ...s, tasks: [{ ...s.tasks[0], status: 'completed' }, s.tasks[1]], dispatches: [{ ...s.dispatches[0], ...ended }] }
    expect(startEnds(over, 't2')).toEqual([])
    expect(rememberedFolders(over)).toEqual([ROOT])
  })
})

describe('the branch a result came back on', () => {
  const HEAD = 'd'.repeat(40)
  const result = { runtimeId: 'rt_1', projectId: 'prj', jobId: 'job_r', runId: 'run_r', taskId: 'tsk_r', revision: 1, base: 'c'.repeat(40), head: HEAD, changedPaths: [], checks: [], startedAt: NOW, finishedAt: LATER, limitations: [] }
  const s = state({
    tasks: [placedTask('t1', { status: 'completed' }), task('t2', { deps: ['t1'] })],
    dispatches: [dispatch('d1', { ...ended, accountId: '', remote: remote({ phase: 'fetching', branch: 'me/part', result }) })]
  })

  it('is an end: a later start is built on it, and it is merged into the Run and with it', () => {
    expect(startEnds(s, 't2')).toEqual([{ branch: 'me/part', commit: HEAD }])
    expect(pendingMerges(s, 't2')).toEqual([{ branch: 'me/part', commit: HEAD }])
    expect(mergedEnds(s, 'run_1')).toEqual([{ branch: 'me/part', commit: HEAD }, ROOT])
    expect(runWorktrees(s, 'run_1')).toEqual([ROOT])
    expect(resultBranches(s, 'run_1')).toEqual(['me/part'])
  })

  it('of an attempt that was done again is not merged, and still goes with the Run', () => {
    const again: OrchState = {
      ...s,
      dispatches: [
        dispatch('d0', { ...ended, outcome: 'failed', accountId: '', remote: remote({ phase: 'fetching', branch: 'me/first', result }) }),
        ...s.dispatches
      ]
    }
    expect(mergedEnds(again, 'run_1')).toEqual([{ branch: 'me/part', commit: HEAD }, ROOT])
    expect(resultBranches(again, 'run_1')).toEqual(['me/first', 'me/part'])
  })

  it('is given to the agent that merges it by its commit, since no worktree has it checked out', () => {
    const text = buildIntegrationSpec({ mergeInto: ROOT, reason: 'r', worktrees: [{ path: '/w/a', branch: 'a' }, { branch: 'me/part', commit: HEAD }] })
    expect(text).toContain('1. git merge --no-edit refs/heads/a')
    expect(text).toContain(`2. git merge --no-edit ${HEAD}`)
    expect(text).toContain('me/part')
    expect(text).not.toContain('undefined')
  })
})

describe('an attempt a move left behind', () => {
  it('is neither started from nor merged, though it succeeded', () => {
    const s = state({
      tasks: [task('t1', { status: 'completed' }), task('t2', { deps: ['t1'] })],
      dispatches: [
        dispatch('d1', { ...ended, cwd: '/p-worktrees/a', superseded: true }),
        dispatch('d2', { ...ended, cwd: '/p-worktrees/b' })
      ]
    })
    expect(startEnds(s, 't2')).toEqual(['/p-worktrees/b'])
    expect(mergedEnds(s, 'run_1')).toEqual(['/p-worktrees/b', ROOT])
    // Deleting the Run still removes its folder
    expect(runWorktrees(s, 'run_1')).toContain('/p-worktrees/a')
  })
})

describe('what counts', () => {
  const placed = (n: number): Task[] => Array.from({ length: n }, (_, i) => placedTask(`r${i}`))

  it('a placed Task is a slot without an account, and nobody is asked for one', () => {
    const s = state({ tasks: [placedTask('t1')] })
    expect(slotsToFill(s)).toEqual([{ runId: 'run_1', taskId: 't1', accountIds: [], placement }])
    expect(tasksMissingAccounts(s)).toEqual([])
  })

  it('is Astera’s to start in a Run a coordinator drives too, while that Run may go on', () => {
    const s = state({ tasks: [placedTask('t1'), task('t2')] }, { autoDispatch: undefined })
    expect(slotsToFill(s).map((x) => x.taskId)).toEqual(['t1'])
    const paused: OrchState = { ...s, runs: s.runs.map((r) => ({ ...r, paused: true })) }
    expect(slotsToFill(paused)).toEqual([])
  })

  it('the Job’s concurrency counts it, and the computer’s own count does not', () => {
    const s = state({
      tasks: [placedTask('t1', { status: 'dispatched' }), task('t2'), task('t3')],
      dispatches: [dispatch('d1', { remote: remote() })]
    })
    expect(slotsToFill(s)).toHaveLength(1)
    expect(roomIn(s, 'run_1')).toBe(1)
    expect(openWorkCount(s)).toBe(0)
  })

  it('starts where this computer has no room left, and takes none of the room there is', () => {
    const s = state({ tasks: [...placed(1), task('t2')] })
    const none = slotsWithin(s, 0)
    expect(none.slots.map((x) => x.taskId)).toEqual(['r0'])
    expect(none.held).toEqual({ run_1: 1 })
    expect(slotsWithin(s, 1).slots.map((x) => x.taskId).sort()).toEqual(['r0', 't2'])
  })
})

describe('the records a Job and a Task are made with', () => {
  it('a Job keeps its computers and its mark, and each Run’s copy of a Task keeps where it goes', () => {
    const job = createJob(state({ jobs: [], runs: [] }), {
      objective: 'o', cwd: PROJECT, computers: { here: true, remotes: [{ runtimeId: 'rt_1', projectId: 'prj_there' }] }
    }, NOW)
    if (!job.ok) throw new Error(job.error)
    expect(job.value.computers).toEqual({ here: true, remotes: [{ runtimeId: 'rt_1', projectId: 'prj_there' }] })
    const def = createTask(job.state, { jobId: job.value.id, title: 't', spec: 's', deps: [], placement: { ...placement, checkIds: ['c1'], review: true } }, NOW)
    if (!def.ok) throw new Error(def.error)
    const run = startJobRun(def.state, job.value.id, NOW)
    if (!run.ok) throw new Error(run.error)
    const copy = run.state.tasks.find((t) => t.runId === run.value.id)
    expect(copy?.placement).toEqual({ ...placement, checkIds: ['c1'], review: true })
    expect(copy?.placement?.accountIds).not.toBe(def.value.placement?.accountIds)
    const placed = createJob(state(), { objective: 'o', cwd: PROJECT, placed: { key: KEY, from: 'my-pc', base: 'b' } }, NOW)
    expect(placed.ok && placed.value.placed).toEqual({ key: KEY, from: 'my-pc', base: 'b' })
  })

  it('a Task goes to an account or an agent here, or to another computer, not both', () => {
    const s = state()
    for (const also of [{ accountIds: ['a'] }, { externalAgentId: 'ext_1' }, { validateConfigIds: ['c'] }, { reviewRequested: true }])
      expect(createTask(s, { runId: 'run_1', title: 't', spec: 's', deps: [], placement, ...also }, NOW)).toMatchObject({ ok: false })
  })
})

// A Host with no app and nothing running leaves (host/server.ts armIdle). With one of these it would leave the Job where it is
// for good: nobody else goes on when the other computer answers again.
describe('what another computer still has to do with this one', () => {
  const at = Date.parse(LATER)
  it('is a Task that starts there by itself once it answers', () => {
    const waiting = state({ tasks: [placedTask('t1')] })
    expect(waitsOnRemotes(waiting, at)).toBe(true)
    // Nothing goes on by itself: stopped, started by a coordinator, on this computer, or after another that is not done
    expect(waitsOnRemotes({ ...waiting, runs: waiting.runs.map((r) => ({ ...r, paused: true })) }, at)).toBe(false)
    expect(waitsOnRemotes({ ...waiting, jobs: waiting.jobs.map((j) => ({ ...j, autoDispatch: false })), runs: waiting.runs.map((r) => ({ ...r, autoDispatch: false })) }, at)).toBe(false)
    expect(waitsOnRemotes(state({ tasks: [task('t1')] }), at)).toBe(false)
    expect(waitsOnRemotes(state({ tasks: [placedTask('t1', { status: 'pending' }), placedTask('t2', { status: 'completed' })] }), at)).toBe(false)
  })
  it('is a stop it was not told yet, for as long as it would work on without it', () => {
    const owed = state({ owedStops: [{ runtimeId: 'rt_1', key: KEY, at: NOW }] })
    expect(waitsOnRemotes(owed, at)).toBe(true)
    expect(waitsOnRemotes(owed, Date.parse(NOW) + LEASE_MS + 1000)).toBe(false)
    expect(waitsOnRemotes(state({ owedStops: [] }), at)).toBe(false)
  })
})

describe('stampRemoteWork', () => {
  const open = state({ tasks: [placedTask('t1', { status: 'dispatched' })], dispatches: [dispatch('d1', { remote: remote() })] })
  const owed = [{ runtimeId: 'rt_1', key: KEY, at: LATER }]

  it('owes the remote an end for each attempt a commit closes, however it was closed, once', () => {
    const closed: OrchState = { ...open, dispatches: [{ ...open.dispatches[0], endedAt: LATER, closedBy: 'stop' }] }
    const next = stampRemoteWork(open, closed, LATER)
    expect(next.owedStops).toEqual(owed)
    expect(stampRemoteWork(next, next, '2026-12-29T00:00:00.000Z')).toBe(next)
    const done: OrchState = { ...open, dispatches: [{ ...open.dispatches[0], ...ended }] }
    expect(stampRemoteWork(open, done, LATER).owedStops).toEqual(owed)
  })

  it('and for one deleted with its Run or its Job', () => {
    expect(stampRemoteWork(open, deleteRuns(open, new Set(['run_1'])), LATER).owedStops).toEqual(owed)
    expect(stampRemoteWork(open, deleteJobs(open, new Set(open.jobs.map((j) => j.id))), LATER).owedStops).toEqual(owed)
  })

  it('owes nothing for an attempt that goes on, for one here, or for a commit that says nothing of them', () => {
    expect(stampRemoteWork(open, open, LATER)).toBe(open)
    const here = state({ tasks: [task('t1')], dispatches: [dispatch('d1')] })
    const closed: OrchState = { ...here, dispatches: [{ ...here.dispatches[0], ...ended }] }
    expect(stampRemoteWork(here, closed, LATER)).toBe(closed)
  })

  it('keeps what is owed and what was placed over a copy the app sent, which knows of neither or an older one', () => {
    const has: OrchState = { ...open, owedStops: [{ runtimeId: 'rt_2', key: 'plc_x', at: NOW }], placements: [{ key: 'plc_y', at: NOW }], silentRemotes: [{ runtimeId: 'rt_3', at: NOW }] }
    const { owedStops: _a, placements: _b, silentRemotes: _c, ...bare } = has
    const next = stampRemoteWork(has, bare as OrchState, LATER, { fromApp: true })
    expect(next.owedStops).toEqual(has.owedStops)
    expect(next.placements).toEqual(has.placements)
    expect(next.silentRemotes).toEqual(has.silentRemotes)
    // The Host's own commands do take entries away
    expect(stampRemoteWork(has, { ...has, owedStops: [] }, LATER).owedStops).toEqual([])
  })
})

describe('a computer that handed work over and does not ask for it', () => {
  const HOUR = 3_600_000
  const at = Date.parse(NOW)
  const time = (ms: number): string => new Date(at + ms).toISOString()
  const base = state()
  const placed: OrchState = {
    ...base,
    jobs: [{ ...base.jobs[0], placed: { key: KEY, from: 'laptop', base: 'c'.repeat(40) } }],
    tasks: [task('t1', { status: 'dispatched' })],
    placements: [{ key: KEY, jobId: base.jobs[0].id, at: NOW }]
  }
  const asked = (askedAt: string): OrchState => ({ ...placed, placements: [{ ...placed.placements![0], askedAt }] })

  it('is away after a day of it, counted from when it handed the work over or last asked', () => {
    expect(LEASE_MS - ASKED_SAVED_MS).toBe(24 * HOUR)
    expect(awayTasks(placed, at + LEASE_MS)).toEqual(new Set())
    expect(awayTasks(placed, at + LEASE_MS + 1)).toEqual(new Set(['t1']))
    expect(awayTasks(asked(time(5 * HOUR)), at + LEASE_MS + 1)).toEqual(new Set())
    expect(awayTasks({ ...asked(NOW), jobs: base.jobs }, at + 2 * LEASE_MS)).toEqual(new Set())
  })

  it('is written down when it asks, once an hour, and sooner while a worker’s question is open', () => {
    expect(askedFor(placed, [KEY], time(ASKED_SAVED_MS - 1))).toBe(placed)
    const saved = askedFor(placed, [KEY, `plc_${'b'.repeat(32)}`], time(ASKED_SAVED_MS))
    expect(saved.placements).toEqual([{ ...placed.placements![0], askedAt: time(ASKED_SAVED_MS) }])
    expect(askedFor(saved, [KEY], time(ASKED_SAVED_MS + 1))).toBe(saved)
    const question = { id: 'msg_1', runId: 'run_1', type: 'question' as const, taskId: 't1', dispatchId: 'd1', subject: '?', body: '?', answered: false, createdAt: NOW }
    const open = { ...placed, messages: [question] }
    expect(askedFor(open, [KEY], time(ASKED_SAVED_QUESTION_MS - 1))).toBe(open)
    expect(askedFor(open, [KEY], time(ASKED_SAVED_QUESTION_MS)).placements![0].askedAt).toBe(time(ASKED_SAVED_QUESTION_MS))
    // Nothing is waited for any more
    const stopped = { ...placed, placements: [{ ...placed.placements![0], stoppedAt: NOW }] }
    expect(askedFor(stopped, [KEY], time(48 * HOUR))).toBe(stopped)
  })

  it('has not heard a question after ten minutes without asking, counted from the question at the earliest', () => {
    expect(UNHEARD_MS - ASKED_SAVED_QUESTION_MS).toBe(10 * 60_000)
    const run = placed.runs[0]
    expect(unheard(placed, run, NOW, at + UNHEARD_MS)).toBe(false)
    expect(unheard(placed, run, NOW, at + UNHEARD_MS + 1)).toBe(true)
    expect(unheard(placed, run, time(HOUR), at + HOUR + UNHEARD_MS)).toBe(false)
    expect(unheard(asked(time(HOUR)), run, NOW, at + HOUR + UNHEARD_MS)).toBe(false)
    expect(unheard(asked(time(HOUR)), run, NOW, at + HOUR + UNHEARD_MS + 1)).toBe(true)
    // Work of this computer's own is nobody else's to answer
    expect(unheard(base, base.runs[0], NOW, at)).toBe(true)
  })
})

describe('what outlives a restart', () => {
  let dir: string
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-placed-')) })
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }) })
  const load = async (s: OrchState, nowMs = Date.parse(LATER)): Promise<OrchState> => {
    const file = path.join(dir, 'orchestration.json')
    await fs.writeFile(file, JSON.stringify(s))
    const store = new OrchestrationStore(file, () => nowMs)
    await store.load({ aliveSessionIds: new Set() })
    return store.get()
  }

  it('an attempt on another computer stays open, where one here is closed', async () => {
    const s = await load(state({
      tasks: [placedTask('t1', { status: 'dispatched' }), task('t2', { status: 'dispatched' })],
      dispatches: [dispatch('d1', { remote: remote() }), dispatch('d2', { taskId: 't2' })]
    }))
    expect(s.dispatches.map((d) => d.endedAt === undefined)).toEqual([true, false])
  })

  it('what was placed here and what is owed there are kept, with their Job deleted', async () => {
    const s = state({ placements: [{ key: KEY, jobId: 'job_gone', at: NOW }], owedStops: [{ runtimeId: 'rt_1', key: KEY, at: NOW }] })
    const gone = deleteJobs(s, new Set(s.jobs.map((j) => j.id)))
    expect(gone.placements).toEqual(s.placements)
    expect(gone.owedStops).toEqual(s.owedStops)
    const back = await load(gone)
    expect(back.placements).toEqual(s.placements)
    expect(back.owedStops).toEqual(s.owedStops)
  })

  const old = Date.parse(NOW)
  const placedJob = (entry: Partial<NonNullable<OrchState['placements']>[number]>): OrchState => {
    const s = state({ tasks: [task('t1', { status: 'completed' })] })
    const jobs = s.jobs.map((j) => ({ ...j, placed: { key: KEY, from: 'my-pc', base: 'b' } }))
    return { ...s, jobs, placements: [{ key: KEY, jobId: jobs[0].id, at: NOW, ...entry }] }
  }

  it('the clean-up leaves a placed Job alone until its result was taken, and counts from there', async () => {
    const waiting = await load(placedJob({}), old + 3 * RUN_TTL_MS)
    expect(waiting.runs).toHaveLength(1)
    const taken = new Date(old + 2 * RUN_TTL_MS).toISOString()
    expect((await load(placedJob({ releasedAt: taken }), old + 2.5 * RUN_TTL_MS)).runs).toHaveLength(1)
    const gone = await load(placedJob({ releasedAt: taken }), old + 3 * RUN_TTL_MS + 1000)
    expect(gone.runs).toEqual([])
    // Its one Run gone, the plan is nobody's either, and its key can come no more
    expect(gone.jobs).toEqual([])
    expect(gone.placements).toEqual([])
  })

  it('and leaves its plan while a later Run of it, which a person there started, is kept', async () => {
    const s = placedJob({ releasedAt: NOW })
    const at = new Date(old + RUN_TTL_MS).toISOString()
    const again: OrchState = {
      ...s,
      runs: [...s.runs, { ...s.runs[0], id: 'run_2', ordinal: 2, createdAt: at }],
      tasks: [...s.tasks, { ...s.tasks[0], id: 't2', runId: 'run_2', createdAt: at, updatedAt: at }]
    }
    const kept = await load(again, old + RUN_TTL_MS + 1000)
    expect([kept.runs.map((r) => r.id), kept.jobs.length]).toEqual([['run_2'], 1])
    const gone = await load(again, old + 2 * RUN_TTL_MS + 1000)
    expect([gone.runs, gone.jobs, gone.placements]).toEqual([[], [], []])
  })

  it('a key stopped before it was placed is forgotten after as long', async () => {
    const stopped = state({ placements: [{ key: KEY, at: NOW, stoppedAt: NOW }] })
    expect((await load(stopped, old + RUN_TTL_MS - 1000)).placements).toHaveLength(1)
    expect((await load(stopped, old + RUN_TTL_MS + 1000)).placements).toEqual([])
  })
})
