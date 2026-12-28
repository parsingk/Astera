// The Host's gate for a Job's work agent (remote short resources design §5.2, §5.3): the figures the command layer
// decides by, the loop's own question, and what is held now and why. Only on a computer used as a remote.
import { describe, it, expect, vi } from 'vitest'
import { GATE_READ_BOUND_MS, createHostAdmission } from './admission'
import { GIB } from '../core/remote/overview'
import { LIMIT_DEFAULTS, type RuntimeLimits } from '../core/remote/limits'
import { LEASE_MS } from '../core/orchestration/remotePlacement'
import { emptyState, type OrchState } from '../core/orchestration/state'
import type { Dispatch, Job, JobRun, Task } from '../core/orchestration/types'

const NOW = '2026-12-25T00:00:00.000Z'
const job = (id: string, over: Partial<Job> = {}): Job => ({ id, objective: id, cwd: '/p', createdAt: NOW, concurrency: 3, autoDispatch: true, ...over })
const run = (id: string, jobId: string): JobRun => ({ id, jobId, ordinal: 0, createdAt: NOW }) as JobRun
const task = (id: string, runId: string, over: Partial<Task> = {}): Task => ({
  id,
  runId,
  title: id,
  spec: 's',
  deps: [],
  status: 'ready',
  accountIds: ['acc'],
  consecutiveFailures: 0,
  createdAt: NOW,
  updatedAt: NOW,
  ...over
})
const open = (id: string, taskId: string): Dispatch =>
  ({ id, taskId, provider: 'claude', accountId: 'acc', sessionId: `s_${id}`, cwd: '/p', specPath: '/s', startedAt: NOW, workerState: 'ready', retained: false }) as Dispatch

/** Two Jobs, each with one Run and three ready Tasks. */
const twoJobs = (over: Partial<OrchState> = {}): OrchState => ({
  ...emptyState(),
  jobs: [job('job_1'), job('job_2')],
  runs: [run('run_1', 'job_1'), run('run_2', 'job_2')],
  tasks: [...[1, 2, 3].map((n) => task(`a${n}`, 'run_1')), ...[1, 2, 3].map((n) => task(`b${n}`, 'run_2'))],
  ...over
})

const rig = (
  o: {
    open?: boolean
    limits?: Partial<RuntimeLimits>
    free?: number | null
    available?: number | null
    state?: OrchState
    after?: (ms: number, fn: () => void) => () => void
    nowMs?: number
  } = {}
) => {
  let state = o.state ?? twoJobs()
  let free: number | null = o.free === undefined ? 100 * GIB : o.free
  let available: number | null = o.available === undefined ? 8 * GIB : o.available
  const disk = vi.fn(async () => (free === null ? null : { free }))
  const memory = vi.fn(async () => (available === null ? null : { total: 16 * GIB, available }))
  const remote = vi.fn(async () => ({ open: o.open ?? true, limits: { ...LIMIT_DEFAULTS, ...o.limits } }))
  const gate = createHostAdmission({ remote, disk, memory, state: () => state, ...(o.after ? { after: o.after } : {}), ...(o.nowMs !== undefined ? { nowMs: () => o.nowMs! } : {}) })
  return {
    gate,
    disk,
    memory,
    remote,
    set: (next: OrchState) => { state = next },
    state: () => state,
    setFree: (n: number | null) => { free = n },
    setAvailable: (n: number | null) => { available = n }
  }
}

describe('a computer that is not used as a remote', () => {
  it('holds nothing back and measures nothing', async () => {
    const r = rig({ open: false, free: 1 })
    expect(await r.gate.figures()).toBeNull()
    expect(await r.gate.ask()).toEqual({ ok: true, room: Infinity })
    expect(await r.gate.now()).toEqual({ hold: null, held: {}, n: 0 })
    expect(await r.gate.limits()).toBeNull()
    expect(r.disk).not.toHaveBeenCalled()
    expect(r.memory).not.toHaveBeenCalled()
  })
})

describe('a computer used as a remote', () => {
  it('gives the command layer its limits and the two figures', async () => {
    const r = rig({ limits: { jobWorkers: 4 } })
    expect(await r.gate.figures()).toEqual({
      limits: { jobWorkers: 4, freeDiskGb: 5, freeMemoryPercent: 5 },
      disk: { free: 100 * GIB },
      memory: { total: 16 * GIB, available: 8 * GIB }
    })
    expect(await r.gate.limits()).toEqual({ jobWorkers: 4, freeDiskGb: 5, freeMemoryPercent: 5 })
  })

  it('tells the loop how much room there is, counting every open work agent', async () => {
    const r = rig({ limits: { jobWorkers: 4 }, state: twoJobs({ dispatches: [open('d1', 'a1'), open('d2', 'b1')] }) })
    expect(await r.gate.ask()).toEqual({ ok: true, room: 2 })
  })

  it('holds for the disk, the memory and the limit', async () => {
    expect(await rig({ free: 3 * GIB }).gate.ask()).toEqual({ ok: false, hold: { why: 'disk', free: 3 * GIB, keep: 5 * GIB } })
    expect(await rig({ available: 0.5 * GIB }).gate.ask()).toMatchObject({ ok: false, hold: { why: 'memory', keepPercent: 5 } })
    const full = rig({ limits: { jobWorkers: 1 }, state: twoJobs({ dispatches: [open('d1', 'a1')] }) })
    expect(await full.gate.ask()).toEqual({ ok: false, hold: { why: 'limit', limit: 1, open: 1 } })
  })

  it('asked about shortage only, the limit is not counted', async () => {
    const full = rig({ limits: { jobWorkers: 1 }, state: twoJobs({ dispatches: [open('d1', 'a1')] }) })
    expect(await full.gate.ask({ shortageOnly: true })).toEqual({ ok: true, room: Infinity })
    expect(await rig({ free: 1 }).gate.ask({ shortageOnly: true })).toMatchObject({ ok: false, hold: { why: 'disk' } })
  })

  it('a figure that cannot be read, or a read that throws, holds nothing back', async () => {
    const r = rig({ free: null, available: null })
    expect(await r.gate.ask()).toEqual({ ok: true, room: 6 })
    r.disk.mockRejectedValueOnce(new Error('statfs failed'))
    r.memory.mockRejectedValueOnce(new Error('no meminfo'))
    expect(await r.gate.ask()).toEqual({ ok: true, room: 6 })
  })

  it('settings that cannot be read hold nothing back', async () => {
    const r = rig()
    r.remote.mockRejectedValueOnce(new Error('remote-runtime.json is not JSON'))
    expect(await r.gate.ask()).toEqual({ ok: true, room: Infinity })
  })

  // Final review, Important 1: every start of a Job's work agent, the loop and the Jobs view wait on these reads. One
  // that never comes back must cost a bound and then read as "cannot be told", whatever the reader behind it does.
  const bound = () => {
    const waits: Array<{ ms: number; fn: () => void }> = []
    return { after: (ms: number, fn: () => void) => (waits.push({ ms, fn }), () => {}), pass: () => waits.splice(0).forEach((w) => w.fn()), waits }
  }
  const never = (): Promise<never> => new Promise(() => {})
  const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

  it('a disk read that does not come back holds nothing back once the bound passes', async () => {
    const b = bound()
    const r = rig({ after: b.after })
    r.disk.mockImplementation(never)
    const asked = r.gate.figures()
    await settled()
    b.pass()
    expect(await asked).toEqual({ limits: LIMIT_DEFAULTS, disk: null, memory: { total: 16 * GIB, available: 8 * GIB } })
    const again = r.gate.ask()
    await settled()
    b.pass()
    expect(await again).toEqual({ ok: true, room: 6 })
  })

  it('a memory read that does not come back holds nothing back once the bound passes', async () => {
    const b = bound()
    const r = rig({ after: b.after, free: 100 * GIB })
    r.memory.mockImplementation(never)
    const asked = r.gate.figures()
    await settled()
    b.pass()
    expect(await asked).toEqual({ limits: LIMIT_DEFAULTS, disk: { free: 100 * GIB }, memory: null })
  })

  it('settings whose read does not come back hold nothing back, and what is held now still answers', async () => {
    const b = bound()
    const r = rig({ after: b.after })
    r.remote.mockImplementation(never)
    const asked = r.gate.now()
    await settled()
    b.pass()
    expect(await asked).toEqual({ hold: null, held: {}, n: 0 })
  })

  it('waits three seconds for a read, a little over what one disk read is given', async () => {
    const b = bound()
    const r = rig({ after: b.after })
    await r.gate.figures()
    expect(new Set(b.waits.map((w) => w.ms))).toEqual(new Set([GATE_READ_BOUND_MS]))
    expect(GATE_READ_BOUND_MS).toBe(3_000)
  })
})

// Remote short resources design §5.7: what a record of an ended work agent says the Runtime was short of
describe('what the Runtime is short of, for a record', () => {
  const MIB = 1024 ** 2
  it('nothing on a computer that is not used as a remote, and nothing is measured', async () => {
    const r = rig({ open: false, free: 5 * MIB })
    expect(await r.gate.shortNote()).toBeNull()
    expect(r.disk).not.toHaveBeenCalled()
  })
  it('a full disk, then short memory, then nothing', async () => {
    const r = rig({ free: 12 * MIB, available: 0.6 * GIB })
    expect(await r.gate.shortNote()).toBe("the Runtime's disk was full (12 MB free)")
    r.setFree(50 * GIB)
    expect(await r.gate.shortNote()).toBe('the Runtime was short of memory (15.4 of 16 GB in use)')
    r.setAvailable(8 * GIB)
    expect(await r.gate.shortNote()).toBeNull()
  })
  it('a figure that cannot be read is no reason', async () => {
    const r = rig({ free: 12 * MIB })
    r.disk.mockRejectedValueOnce(new Error('statfs failed'))
    expect(await r.gate.shortNote()).toBeNull()
  })
})

describe('what is held now', () => {
  it('nothing, with room for everything', async () => {
    expect(await rig().gate.now()).toEqual({ hold: null, held: {}, n: 0 })
  })

  it('every slot, and why, while the disk is short', async () => {
    const r = rig({ free: 3 * GIB })
    expect(await r.gate.now()).toEqual({ hold: { why: 'disk', free: 3 * GIB, keep: 5 * GIB }, held: { run_1: 3, run_2: 3 }, n: 6 })
  })

  it('a short disk is said even when no Job has work waiting: it is what a person must act on', async () => {
    const r = rig({ free: 3 * GIB, state: emptyState() })
    expect(await r.gate.now()).toEqual({ hold: { why: 'disk', free: 3 * GIB, keep: 5 * GIB }, held: {}, n: 0 })
  })

  it('what is past the limit, per Job, the Job with the fewest open first', async () => {
    const r = rig({ limits: { jobWorkers: 4 } })
    // six slots, room for four: two each, then one each held
    expect(await r.gate.now()).toEqual({ hold: { why: 'limit', limit: 4, open: 0 }, held: { run_1: 1, run_2: 1 }, n: 2 })
  })

  it('the limit is no reason while nothing waits for it', async () => {
    const s = twoJobs({ tasks: [task('a1', 'run_1', { status: 'dispatched' })], dispatches: [open('d1', 'a1')] })
    expect(await rig({ limits: { jobWorkers: 1 }, state: s }).gate.now()).toEqual({ hold: null, held: {}, n: 0 })
  })

  it('counts a restart, a repair or a reviewer that was noted as held, under its Job', async () => {
    const s = twoJobs({ tasks: [task('a1', 'run_1', { status: 'dispatched' }), task('b1', 'run_2', { status: 'reviewing' })] })
    const r = rig({ free: 3 * GIB, state: s })
    r.gate.note('a1', 'restart')
    r.gate.note('b1', 'check')
    r.gate.note('b1', 'check')
    expect(await r.gate.now()).toMatchObject({ held: { run_1: 1, run_2: 1 }, n: 2 })
    r.gate.clear('a1')
    expect(await r.gate.now()).toMatchObject({ held: { run_2: 1 }, n: 1 })
  })

  it('a held restart takes a place in its Job’s own room: one place, a restart and a ready Task, is one waiting', async () => {
    const s = twoJobs({
      jobs: [job('job_1', { concurrency: 1 })],
      runs: [run('run_1', 'job_1')],
      tasks: [task('a1', 'run_1', { status: 'dispatched' }), task('a2', 'run_1')]
    })
    const r = rig({ free: 3 * GIB, state: s })
    r.gate.note('a1', 'restart')
    expect(await r.gate.now()).toMatchObject({ held: { run_1: 1 }, n: 1 })
  })

  it('with room in the Job for both, a held restart and a ready Task are two waiting', async () => {
    const s = twoJobs({
      jobs: [job('job_1', { concurrency: 2 })],
      runs: [run('run_1', 'job_1')],
      tasks: [task('a1', 'run_1', { status: 'dispatched' }), task('a2', 'run_1')]
    })
    const r = rig({ free: 3 * GIB, state: s })
    r.gate.note('a1', 'restart')
    expect(await r.gate.now()).toMatchObject({ held: { run_1: 2 }, n: 2 })
  })

  it('a held repair or reviewer is counted beside the Job’s places: it finishes work that already has one', async () => {
    const s = twoJobs({
      jobs: [job('job_1', { concurrency: 1 })],
      runs: [run('run_1', 'job_1')],
      tasks: [task('a1', 'run_1', { status: 'reviewing' }), task('a2', 'run_1')]
    })
    const r = rig({ free: 3 * GIB, state: s })
    r.gate.note('a1', 'check')
    expect(await r.gate.now()).toMatchObject({ held: { run_1: 2 }, n: 2 })
  })

  it('forgets a note whose Task finished or is gone', async () => {
    const s = twoJobs({ tasks: [task('a1', 'run_1', { status: 'reviewing' })] })
    const r = rig({ free: 3 * GIB, state: s })
    r.gate.note('a1', 'check')
    r.gate.note('gone', 'restart')
    r.set({ ...s, tasks: [task('a1', 'run_1', { status: 'completed' })] })
    expect(await r.gate.now()).toMatchObject({ held: {}, n: 0 })
    // and it stays forgotten
    r.set(s)
    expect(await r.gate.now()).toMatchObject({ held: {}, n: 0 })
  })
})

describe('work another computer handed over, which it does not ask for any more', () => {
  const s = twoJobs()
  const placed: OrchState = {
    ...s,
    jobs: [{ ...s.jobs[0], placed: { key: 'plc_1', from: 'laptop', base: 'c'.repeat(40) } }, s.jobs[1]],
    placements: [{ key: 'plc_1', jobId: 'job_1', at: NOW }]
  }
  const nowMs = Date.parse(NOW) + LEASE_MS + 1

  it('starts nothing more, whatever room there is, on a computer that takes no other connections too', async () => {
    for (const open of [true, false]) {
      const r = rig({ state: placed, nowMs, open })
      expect(await r.gate.ask({ taskId: 'a1' })).toEqual({ ok: false, hold: { why: 'away' } })
      expect(await r.gate.ask({ shortageOnly: true, taskId: 'a1' })).toEqual({ ok: false, hold: { why: 'away' } })
      expect(await r.gate.ask({ taskId: 'b1' })).toMatchObject({ ok: true })
    }
    expect(await rig({ state: placed, nowMs: Date.parse(NOW) }).gate.ask({ taskId: 'a1' })).toMatchObject({ ok: true })
  })

  it('is named by its Run, beside what waits for room', async () => {
    const r = rig({ state: placed, nowMs, limits: { jobWorkers: 1 } })
    r.gate.note('a1', 'check')
    expect(await r.gate.now()).toEqual({ hold: { why: 'limit', limit: 1, open: 0 }, held: { run_2: 2 }, n: 2, away: ['run_1'] })
    expect(await rig({ state: placed, nowMs, open: false }).gate.now()).toEqual({ hold: null, held: {}, n: 0, away: ['run_1'] })
    // Nothing of it would start now
    const working = { ...placed, tasks: placed.tasks.map((t) => (t.runId === 'run_1' ? { ...t, status: 'dispatched' as const } : t)) }
    expect(await rig({ state: working, nowMs }).gate.now()).not.toHaveProperty('away')
  })
})

describe('while the Runtime is about to change version (remote update design §5.4)', () => {
  const hold = { why: 'update', version: '1.6.0' }

  it('holds every start, a repair included, and says so even when nothing waits', async () => {
    const r = rig()
    r.gate.setUpdate('1.6.0')
    expect(await r.gate.ask()).toEqual({ ok: false, hold })
    expect(await r.gate.ask({ shortageOnly: true })).toEqual({ ok: false, hold })
    expect(await r.gate.now()).toMatchObject({ hold, n: 6 })
    r.set(emptyState())
    expect(await r.gate.now()).toEqual({ hold, held: {}, n: 0 })
  })

  it('holds on a computer that is not used as a remote, and still measures nothing there', async () => {
    const r = rig({ open: false })
    r.gate.setUpdate('1.6.0')
    expect(await r.gate.ask()).toEqual({ ok: false, hold })
    expect(await r.gate.figures()).toEqual({ limits: LIMIT_DEFAULTS, disk: null, memory: null, update: '1.6.0' })
    expect(r.disk).not.toHaveBeenCalled()
    expect(await r.gate.limits()).toBeNull()
  })

  it('opens again when it is called off', async () => {
    const r = rig({ open: false })
    r.gate.setUpdate('1.6.0')
    r.gate.setUpdate(null)
    expect(await r.gate.ask()).toEqual({ ok: true, room: Infinity })
    expect(await r.gate.figures()).toBeNull()
  })

  it('names the Tasks whose restart, repair or reviewer it holds', () => {
    const r = rig()
    r.gate.note('a1', 'check')
    r.gate.note('b1', 'restart')
    expect([...r.gate.heldTasks()].sort()).toEqual(['a1', 'b1'])
    r.gate.clear('a1')
    expect([...r.gate.heldTasks()]).toEqual(['b1'])
  })
})
