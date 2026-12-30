// What is at work on a Runtime, so that a change of version waits for it (remote update design §5.2).
import { describe, it, expect } from 'vitest'
import { QUIET_OUTPUT_MS, workingNow, type SessionTurn } from './working'
import { emptyState, type OrchState } from '../../core/orchestration/state'
import type { Dispatch, Job, JobRun, Task } from '../../core/orchestration/types'
import type { HostSession } from '../../core/orchestration/command'
import type { ServerRunLive } from '../runs/serverRuns'
import type { ServerShellHeld } from '../../core/remote/serverShells'

const AT = '2026-12-26T00:00:00.000Z'
const NOW = Date.parse(AT)
const job: Job = { id: 'job_1', objective: 'Subtitles', cwd: '/p', createdAt: AT, concurrency: 3, autoDispatch: true }
const run = (over: Partial<JobRun> = {}): JobRun => ({ id: 'run_1', jobId: 'job_1', ordinal: 0, createdAt: AT, ...over }) as JobRun
const task = (id: string, over: Partial<Task> = {}): Task => ({
  id, runId: 'run_1', title: id, spec: 's', deps: [], status: 'ready', accountIds: ['acc'], consecutiveFailures: 0, createdAt: AT, updatedAt: AT, ...over
})
const dispatch = (taskId: string, over: Partial<Dispatch> = {}): Dispatch =>
  ({ id: `d_${taskId}`, taskId, provider: 'claude', accountId: 'acc', sessionId: `s_${taskId}`, cwd: '/p', specPath: '/s', startedAt: AT, workerState: 'ready', retained: false, ...over }) as Dispatch
const state = (tasks: Task[], dispatches: Dispatch[] = [], r: Partial<JobRun> = {}): OrchState => ({ ...emptyState(), jobs: [job], runs: [run(r)], tasks, dispatches })
const session = (id: string, over: Partial<HostSession> = {}): HostSession => ({ id, kind: 'terminal', title: id, accountId: 'acc', cwd: '/p', alive: true, state: 'unknown', ptyId: `pty_${id}`, ...over })

const ask = (
  o: { state?: OrchState; sessions?: HostSession[]; held?: string[]; checking?: string[]; turns?: Record<string, SessionTurn>; output?: Record<string, number>; runs?: number; shells?: number } = {}
) =>
  workingNow({
    state: o.state ?? emptyState(),
    sessions: o.sessions ?? [],
    heldTasks: new Set(o.held),
    checking: (id) => (o.checking ?? []).includes(id),
    turnOf: (s) => o.turns?.[s.id] ?? { state: 'unknown', prompt: false },
    lastOutputAt: (id) => o.output?.[id] ?? null,
    runs: Array.from({ length: o.runs ?? 0 }, (_, n) => ({ runId: `r${n}`, configName: `dev ${n}` }) as unknown as ServerRunLive),
    shells: Array.from({ length: o.shells ?? 0 }, (_, n) => ({ id: `t${n}` }) as unknown as ServerShellHeld),
    now: NOW
  })
const JOB = { kind: 'job', name: 'Subtitles' }

describe('a Job', () => {
  it('is at work with an open Dispatch, and not with only work that is ready to start', () => {
    expect(ask({ state: state([task('a', { status: 'dispatched' }), task('b')], [dispatch('a')]) }).working).toEqual([JOB])
    expect(ask({ state: state([task('a'), task('b', { status: 'pending' })]) }).working).toEqual([])
    // Its worker was stopped or lost: the Task stays dispatched, and nothing works on it
    expect(ask({ state: state([task('a', { status: 'dispatched' })], [dispatch('a', { endedAt: AT })]) }).working).toEqual([])
  })

  it('is at work while its reviewer runs, though the Host no longer calls that checking', () => {
    const s = state([task('a', { status: 'reviewing' })], [dispatch('a', { review: true })])
    expect(ask({ state: s }).working).toEqual([JOB])
    expect(ask({ state: s, held: ['a'] }).working).toEqual([])
  })

  it('is at work while this Host validates a Task of it or starts its review, and not when nobody does', () => {
    for (const status of ['validating', 'reviewing'] as const) {
      const s = state([task('a', { status })])
      expect(ask({ state: s, checking: ['a'] }).working).toEqual([JOB])
      expect(ask({ state: s }).working).toEqual([])
    }
  })

  // Counted, the change would wait for what the gate stopped for the change itself, for ever
  it('is not at work through a repair or a reviewer the gate holds', () => {
    const repair = state([task('a', { status: 'dispatched' })], [dispatch('a')])
    expect(ask({ state: repair, held: ['a'] }).working).toEqual([])
    const review = state([task('a', { status: 'reviewing' })])
    expect(ask({ state: review, held: ['a'], checking: ['a'] }).working).toEqual([])
  })

  it('is not at work while it waits for the checks on GitHub: that wait goes on after a restart', () => {
    const s = state([task('a', { status: 'validating', kind: 'lifecycle', ciWait: { round: 1 } as unknown as Task['ciWait'] })])
    expect(ask({ state: s, checking: ['a'] }).working).toEqual([])
  })

  it('is at work while the checks of a finished Task run again', () => {
    const over = { endedAt: AT }
    expect(ask({ state: state([task('a', { status: 'completed', recheck: { at: AT } })], [], over) }).working).toEqual([JOB])
    expect(ask({ state: state([task('a', { status: 'completed' })], [], over) }).working).toEqual([])
  })

  it('is named once however many of its Tasks are at work', () => {
    const s = state([task('a', { status: 'dispatched' }), task('b', { status: 'reviewing' })], [dispatch('a')])
    expect(ask({ state: s, checking: ['b'] }).working).toEqual([JOB])
  })
})

describe('a Job led by a coordinator', () => {
  const led = state([task('a')], [], { coordinatorSessionId: 'lead' })

  it('is at work while the coordinator’s turn runs or stops at a permission prompt, and not between its turns', () => {
    const turn = (t: SessionTurn) => ask({ state: led, sessions: [session('lead')], turns: { lead: t } })
    expect(turn({ state: 'working', prompt: false }).working).toEqual([JOB])
    expect(turn({ state: 'waiting', prompt: true }).working).toEqual([JOB])
    expect(turn({ state: 'waiting', prompt: false }).working).toEqual([])
  })

  it('done or paused with its coordinator still open, that is an idle session the change ends', () => {
    for (const s of [state([task('a', { status: 'completed' })], [], { coordinatorSessionId: 'lead' }), state([task('a')], [], { coordinatorSessionId: 'lead', paused: true })]) {
      const r = ask({ state: s, sessions: [session('lead')], turns: { lead: { state: 'waiting', prompt: false } } })
      expect(r).toEqual({ working: [], ends: { sessions: 1, terminals: 0, coordinated: 0 } })
      expect(ask({ state: s, sessions: [session('lead')], turns: { lead: { state: 'working', prompt: false } } }).working.map((w) => w.kind)).toEqual(['session'])
    }
  })

  it('is counted among what a change detaches, and its coordinator is no idle session', () => {
    const quiet = ask({ state: led, sessions: [session('lead')], turns: { lead: { state: 'waiting', prompt: false } } })
    expect(quiet.ends).toEqual({ sessions: 0, terminals: 0, coordinated: 1 })
    // Paused, or its Tasks all done: nothing is left to lead
    expect(ask({ state: state([task('a')], [], { coordinatorSessionId: 'lead', paused: true }) }).ends.coordinated).toBe(0)
    expect(ask({ state: state([task('a', { status: 'completed' })], [], { coordinatorSessionId: 'lead' }) }).ends.coordinated).toBe(0)
  })
})

describe('a session', () => {
  it('is at work in its turn or at a permission prompt; between turns it ends with the change', () => {
    const one = (t: SessionTurn) => ask({ sessions: [session('s1', { title: 'Review' })], turns: { s1: t } })
    expect(one({ state: 'working', prompt: false }).working).toEqual([{ kind: 'session', name: 'Review' }])
    expect(one({ state: 'waiting', prompt: true }).working).toEqual([{ kind: 'session', name: 'Review' }])
    expect(one({ state: 'waiting', prompt: false })).toEqual({ working: [], ends: { sessions: 1, terminals: 0, coordinated: 0 } })
  })

  it('a chat is judged by its turn, though the list calls every chat unknown', () => {
    const chat = session('c1', { kind: 'chat', ptyId: undefined, procId: 'p1', state: 'unknown' })
    expect(ask({ sessions: [chat], turns: { c1: { state: 'working', prompt: false } } }).working).toHaveLength(1)
    expect(ask({ sessions: [chat], turns: { c1: { state: 'waiting', prompt: false } } }).working).toHaveLength(0)
  })

  it('with no state to read it is at work until its screen was quiet for a minute', () => {
    const at = (ago: number) => ask({ sessions: [session('s1')], output: { pty_s1: NOW - ago } }).working.length
    expect(QUIET_OUTPUT_MS).toBe(60_000)
    expect(at(0)).toBe(1)
    expect(at(QUIET_OUTPUT_MS - 1)).toBe(1)
    expect(at(QUIET_OUTPUT_MS)).toBe(0)
  })

  it('with neither a state nor a screen to read it is at work: not known is never idle', () => {
    expect(ask({ sessions: [session('c1', { kind: 'chat', ptyId: undefined })] }).working).toHaveLength(1)
    expect(ask({ sessions: [session('s1')] }).working).toHaveLength(1)
  })

  it('an ended one is nothing, a Job’s work agent is the Job’s, and one kept after its work is an idle session', () => {
    expect(ask({ sessions: [session('s1', { alive: false })] })).toEqual({ working: [], ends: { sessions: 0, terminals: 0, coordinated: 0 } })
    const s = state([task('a', { status: 'dispatched' })], [dispatch('a')])
    expect(ask({ state: s, sessions: [session('s_a')], turns: { s_a: { state: 'waiting', prompt: false } } })).toEqual({ working: [JOB], ends: { sessions: 0, terminals: 0, coordinated: 0 } })
    const done = state([task('a', { status: 'completed' })], [dispatch('a', { endedAt: AT, retained: true })])
    expect(ask({ state: done, sessions: [session('s_a')], turns: { s_a: { state: 'waiting', prompt: false } } }).ends.sessions).toBe(1)
  })
})

describe('runs and terminals', () => {
  it('every live run is at work, by its configuration’s name; a terminal never is', () => {
    expect(ask({ runs: 2, shells: 3 })).toEqual({
      working: [{ kind: 'run', name: 'dev 0' }, { kind: 'run', name: 'dev 1' }],
      ends: { sessions: 0, terminals: 3, coordinated: 0 }
    })
  })

  it('Jobs come first, then sessions, then runs', () => {
    const s = state([task('a', { status: 'dispatched' })], [dispatch('a')])
    const r = ask({ state: s, sessions: [session('s1')], turns: { s1: { state: 'working', prompt: false } }, runs: 1 })
    expect(r.working.map((w) => w.kind)).toEqual(['job', 'session', 'run'])
  })
})
