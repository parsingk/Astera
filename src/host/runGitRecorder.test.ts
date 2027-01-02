// The Host records the git range each Run and each attempt worked over (remote runtime design Phase 10), as the state
// moves and around every merge, since nothing can rebuild it once a merge reaps the worktree.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createRunGitRecorder } from './runGitRecorder'
import type { OrchState } from '../core/orchestration/state'

type Rec = Record<string, unknown>

function rig(o: { heads?: Record<string, string>; bases?: Record<string, string>; dirs?: string[]; baseRefs?: Record<string, string> } = {}) {
  const records: Rec[] = []
  const reads: string[] = []
  const logs: string[] = []
  const heads = { ...o.heads }
  const clock = { now: 0 }
  const refAsked: string[] = []
  const rec = createRunGitRecorder({
    now: () => clock.now,
    record: async (args) => void records.push(args),
    headOf: async (cwd) => {
      reads.push(`head ${cwd}`)
      return heads[cwd] ?? null
    },
    mergeBase: async (cwd, ref) => {
      reads.push(`merge-base ${cwd} ${ref}`)
      return o.bases?.[`${cwd} ${ref}`] ?? null
    },
    baseRefOf: (p) => {
      refAsked.push(p)
      return o.baseRefs?.[p] ?? null
    },
    isDir: (p) => (o.dirs ?? []).includes(p),
    log: (m) => void logs.push(m)
  })
  return { rec, records, reads, heads, clock, logs, refAsked }
}

const state = (over: { runs?: Rec[]; dispatches?: Rec[] }): OrchState =>
  ({
    jobs: [{ id: 'job1', cwd: 'P' }],
    runs: over.runs ?? [],
    tasks: [{ id: 't1', runId: 'run1' }],
    dispatches: over.dispatches ?? []
  }) as unknown as OrchState

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 5))

describe('createRunGitRecorder', () => {
  it('a Run in its own worktree starts where that worktree forked from its base', async () => {
    const r = rig({ baseRefs: { W: 'main' }, bases: { 'W main': 'fork1' }, dirs: ['W'] })
    r.rec.onState(state({ runs: [{ id: 'run1', jobId: 'job1', worktree: 'W' }] }))
    await settle()
    expect(r.records).toEqual([{ runId: 'run1', base: 'fork1' }])
  })

  it('a Run in the project folder starts at its HEAD once it has an attempt', async () => {
    const r = rig({ heads: { P: 'p1' }, dirs: ['P'] })
    r.rec.onState(state({ runs: [{ id: 'run1', jobId: 'job1' }] }))
    await settle()
    expect(r.records).toEqual([])
    r.rec.onState(
      state({ runs: [{ id: 'run1', jobId: 'job1' }], dispatches: [{ id: 'd1', taskId: 't1', cwd: 'P', startedAt: '1', git: { base: 'x' } }] })
    )
    await settle()
    expect(r.records).toEqual([{ runId: 'run1', base: 'p1' }])
  })

  it('an attempt records its base when it starts and its head when it ends, with its Run’s head', async () => {
    const r = rig({ heads: { D: 'd0', W: 'w0' }, dirs: ['D', 'W'] })
    const run = { id: 'run1', jobId: 'job1', worktree: 'W', git: { base: 'b' } }
    r.rec.onState(state({ runs: [run], dispatches: [{ id: 'd1', taskId: 't1', cwd: 'D' }] }))
    await settle()
    expect(r.records).toEqual([{ dispatchId: 'd1', base: 'd0' }])
    r.heads.D = 'd1'
    r.heads.W = 'w1'
    r.rec.onState(state({ runs: [run], dispatches: [{ id: 'd1', taskId: 't1', cwd: 'D', git: { base: 'd0' }, endedAt: 'x' }] }))
    await settle()
    expect(r.records.slice(1)).toEqual([
      { runId: 'run1', head: 'w1' },
      { dispatchId: 'd1', head: 'd1' }
    ])
  })

  // The work an attempt builds on is merged into its folder after the attempt is opened, and is not its change
  it('waits for an account’s attempt to have started, and for no external agent’s', async () => {
    const r = rig({ heads: { D: 'before', E: 'e0' }, dirs: ['D', 'E'] })
    const run = { id: 'run1', jobId: 'job1', git: { base: 'b' } }
    const external = { id: 'd2', taskId: 't1', cwd: 'E', specPath: '', externalAgent: { id: 'ext', name: '' } }
    r.rec.onState(state({ runs: [run], dispatches: [{ id: 'd1', taskId: 't1', cwd: 'D', specPath: '' }, external] }))
    await settle()
    expect(r.records).toEqual([{ dispatchId: 'd2', base: 'e0' }])
    r.heads.D = 'merged'
    r.rec.onState(state({ runs: [run], dispatches: [{ id: 'd1', taskId: 't1', cwd: 'D', specPath: 'spec.md' }] }))
    await settle()
    expect(r.records.slice(1)).toEqual([{ dispatchId: 'd1', base: 'merged' }])
  })

  it('reads nothing for an attempt on another computer, whose folder here is only the Run’s root', async () => {
    const r = rig({ heads: { R: 'r0' }, dirs: ['R'] })
    const run = { id: 'run1', jobId: 'job1', git: { base: 'b' } }
    const remote = { key: 'plc_1', runtimeId: 'rt_1', computer: 'build-box', base: 'b', phase: 'placed' }
    r.rec.onState(state({ runs: [run], dispatches: [{ id: 'd1', taskId: 't1', cwd: 'R', specPath: 'x', remote }] }))
    await settle()
    expect(r.records).toEqual([])
  })

  it('reads each thing once, even when the state moves again before the answer', async () => {
    const r = rig({ heads: { D: 'd0' }, dirs: ['D'] })
    const s = state({ runs: [{ id: 'run1', jobId: 'job1', git: { base: 'b' } }], dispatches: [{ id: 'd1', taskId: 't1', cwd: 'D' }] })
    r.rec.onState(s)
    r.rec.onState(s)
    await settle()
    r.rec.onState(s)
    await settle()
    expect(r.reads.filter((x) => x === 'head D')).toEqual(['head D'])
  })

  it('a merge records a Run’s head from its worktree before it, and a Run root’s head after it', async () => {
    const r = rig({ heads: { W: 'tip', R: 'root0' }, dirs: ['W', 'R'] })
    r.rec.onState(
      state({
        runs: [
          { id: 'run1', jobId: 'job1', worktree: 'W', git: { base: 'b' } },
          { id: 'run2', jobId: 'job1', worktree: 'R', git: { base: 'b2' } }
        ]
      })
    )
    await settle()
    r.records.length = 0
    await r.rec.beforeIntegrate('P', ['W'])
    r.heads.R = 'root1'
    await r.rec.afterIntegrate('R')
    expect(r.records).toEqual([
      { runId: 'run1', head: 'tip' },
      { runId: 'run2', head: 'root1' }
    ])
  })

  it('a git that cannot answer records nothing and throws nothing', async () => {
    const r = rig({ dirs: ['W'] })
    r.rec.onState(state({ runs: [{ id: 'run1', jobId: 'job1', worktree: 'W' }] }))
    await settle()
    await r.rec.beforeIntegrate('P', ['W'])
    expect(r.records).toEqual([])
  })
})

// Phase 10 review I1: work from before this phase is not given today's HEAD as its range, a read that failed is tried
// again, and a state full of attempts does not start every git at once.
describe('createRunGitRecorder with work it did not see start', () => {
  it('records no base for an attempt that already ended, and no head for one without a base', async () => {
    const r = rig({ heads: { D: 'd0', P: 'p0' }, dirs: ['D', 'P'] })
    r.rec.onState(
      state({
        runs: [{ id: 'run1', jobId: 'job1' }],
        dispatches: [{ id: 'd1', taskId: 't1', cwd: 'D', startedAt: '1', endedAt: 'x' }]
      })
    )
    await settle()
    expect(r.records).toEqual([])
    expect(r.reads).toEqual([])
  })
  it('a Run in its own worktree with no attempt open gets a base only from where it forked', async () => {
    const r = rig({ heads: { W: 'w0' }, dirs: ['W'] })
    r.rec.onState(state({ runs: [{ id: 'run1', jobId: 'job1', worktree: 'W' }] }))
    await settle()
    expect(r.records).toEqual([])
    expect(r.reads.filter((x) => x.startsWith('head W'))).toEqual([])
  })
  // Phase 11 measurement: a Run worktree the registry does not list (made outside it, or its entry lost) still forks
  // from the project: where it parts from the project's HEAD, while its work is under way (review I1: never for a Run
  // that is not, whose fork point the project may have moved past).
  it('a Run worktree the registry does not know forks where it parts from the project, while an attempt is open', async () => {
    const r = rig({ heads: { P: 'p9' }, bases: { 'W p9': 'fork0' }, dirs: ['W', 'P', 'D'] })
    r.rec.onState(state({ runs: [{ id: 'run1', jobId: 'job1', worktree: 'W' }], dispatches: [{ id: 'd1', taskId: 't1', cwd: 'D', startedAt: '1', git: { base: 'x' } }] }))
    await settle()
    expect(r.records).toEqual([{ runId: 'run1', base: 'fork0' }])
  })
  it('a Run worktree the registry does not know, with no attempt open, is not read at all', async () => {
    const r = rig({ heads: { P: 'p9' }, bases: { 'W p9': 'fork0' }, dirs: ['W', 'P'] })
    r.rec.onState(state({ runs: [{ id: 'run1', jobId: 'job1', worktree: 'W' }] }))
    await settle()
    expect(r.records).toEqual([])
    expect(r.reads).toEqual([])
  })
  // Phase 11 review C1: a merged Run's worktree is reaped while state keeps its path. Reading it fails the same way on
  // every change, so it is read once, never again, and nothing is logged as a retry.
  it('a worktree folder that is gone is not read again on later changes', async () => {
    const r = rig({ baseRefs: { W: 'main' }, dirs: ['P'] })
    const s = state({ runs: [{ id: 'run1', jobId: 'job1', worktree: 'W' }] })
    for (let i = 0; i < 3; i++) {
      r.rec.onState(s)
      await settle()
    }
    expect(r.records).toEqual([])
    expect(r.reads).toEqual([])
  })
  it('an ended attempt whose folder is gone is not read again for its head', async () => {
    const r = rig({ dirs: [] })
    const s = state({ runs: [{ id: 'run1', jobId: 'job1', git: { base: 'b' } }], dispatches: [{ id: 'd1', taskId: 't1', cwd: 'D', startedAt: '1', endedAt: 'x', git: { base: 'd0' } }] })
    for (let i = 0; i < 3; i++) {
      r.rec.onState(s)
      await settle()
    }
    expect(r.reads).toEqual([])
  })
  it('a fresh Run worktree with no work yet is recorded at its fork point', async () => {
    const r = rig({ baseRefs: { W: 'main' }, bases: { 'W main': 'tip0' }, heads: { W: 'tip0' }, dirs: ['W'] })
    r.rec.onState(state({ runs: [{ id: 'run1', jobId: 'job1', worktree: 'W' }] }))
    await settle()
    expect(r.records).toEqual([{ runId: 'run1', base: 'tip0' }])
  })
  // Phase 11 review I1: a branch already merged into its base parts from it at its own tip, an empty range; that is
  // "not recorded" for work from before Phase 10, never "no changes".
  it('a Run worktree already merged into its base gets no base, and is not read again', async () => {
    const r = rig({ baseRefs: { W: 'main' }, bases: { 'W main': 'tip0' }, heads: { W: 'tip0' }, dirs: ['W'] })
    const s = state({ runs: [{ id: 'run1', jobId: 'job1', worktree: 'W' }], dispatches: [{ id: 'd1', taskId: 't1', cwd: 'W', startedAt: '1', endedAt: '2', git: { base: 'x', head: 'y' } }] })
    for (let i = 0; i < 3; i++) {
      r.rec.onState(s)
      await settle()
    }
    expect(r.records).toEqual([])
    expect(r.reads.filter((x) => x.startsWith('merge-base'))).toEqual(['merge-base W main'])
  })
  it('a read that failed is tried again on a later state, once its wait has passed', async () => {
    const r = rig({ dirs: ['D'] })
    const s = state({ runs: [{ id: 'run1', jobId: 'job1', git: { base: 'b' } }], dispatches: [{ id: 'd1', taskId: 't1', cwd: 'D', startedAt: '1' }] })
    r.rec.onState(s)
    await settle()
    expect(r.records).toEqual([])
    r.heads.D = 'd0'
    r.clock.now += 60_000
    r.rec.onState(s)
    await settle()
    expect(r.records).toEqual([{ dispatchId: 'd1', base: 'd0' }])
  })
  // Performance audit H2: a folder git cannot answer for (not a repository, no commit yet) is not asked again on every
  // commit of a busy Run: each failure waits longer, and after a few it is given up with one line in the log.
  it('a folder git keeps failing for is asked less and less, then not at all', async () => {
    const r = rig({ dirs: ['D'] })
    const s = state({ runs: [{ id: 'run1', jobId: 'job1', git: { base: 'b' } }], dispatches: [{ id: 'd1', taskId: 't1', cwd: 'D', startedAt: '1' }] })
    for (let i = 0; i < 50; i++) {
      r.rec.onState(s)
      await settle()
    }
    expect(r.reads.filter((x) => x === 'head D')).toEqual(['head D'])
    for (let i = 0; i < 20; i++) {
      r.clock.now += 3_600_000
      r.rec.onState(s)
      await settle()
    }
    expect(r.reads.filter((x) => x === 'head D').length).toBeLessThanOrEqual(7)
    expect(r.logs.filter((m) => m.includes('giving up')).length).toBe(1)
  })
  // Final review M4: a base read that failed once (git busy, an antivirus holding the process) is asked again within
  // a second or so, on the next commit: waiting 30 s let the worker commit first, and the attempt's diff lost them.
  it('asks again soon after a first failure', async () => {
    const r = rig({ dirs: ['D'] })
    const s = state({ runs: [{ id: 'run1', jobId: 'job1', git: { base: 'b' } }], dispatches: [{ id: 'd1', taskId: 't1', cwd: 'D', startedAt: '1' }] })
    r.rec.onState(s)
    await settle()
    r.clock.now += 1_500
    r.rec.onState(s)
    await settle()
    expect(r.reads.filter((x) => x === 'head D')).toEqual(['head D', 'head D'])
  })
  // Performance audit H2: Runs from before Phase 10, with no attempt open, are not looked over on every commit.
  it('a Run that can get no base is not looked over again until something about it changes', async () => {
    const r = rig({ dirs: ['W'] })
    const s = state({ runs: [{ id: 'run1', jobId: 'job1', worktree: 'W' }], dispatches: [{ id: 'd1', taskId: 't1', cwd: 'W', startedAt: '1', endedAt: '2' }] })
    for (let i = 0; i < 10; i++) r.rec.onState(s)
    expect(r.refAsked.length).toBe(1)
  })
  it('runs at most a few git reads at once', async () => {
    let inFlight = 0
    let most = 0
    const records: unknown[] = []
    const rec = createRunGitRecorder({
      record: async (a) => void records.push(a),
      headOf: async () => {
        inFlight++
        most = Math.max(most, inFlight)
        await new Promise((res) => setTimeout(res, 5))
        inFlight--
        return 'h0'
      },
      mergeBase: async () => null,
      baseRefOf: () => null,
      isDir: () => true,
      log: () => {}
    })
    const dispatches = Array.from({ length: 12 }, (_, i) => ({ id: `d${i}`, taskId: 't1', cwd: `D${i}`, startedAt: '1' }))
    rec.onState(state({ runs: [{ id: 'run1', jobId: 'job1', git: { base: 'b' } }], dispatches }))
    await new Promise((res) => setTimeout(res, 200))
    expect(records.length).toBe(12)
    expect(most).toBeLessThanOrEqual(4)
  })
})

describe('the Host wires the recorder', () => {
  const read = (f: string): string => readFileSync(path.join(__dirname, f), 'utf8')
  it('feeds it every committed state and records through the Host’s own runs-git-record', () => {
    const index = read('index.ts')
    expect(index).toMatch(/onState: \(state, version\) => \{[\s\S]{0,200}?runGit\?\.onState\(state\)/)
    expect(index).toContain("record: (args) => orch.handle('runs-git-record', args)")
    expect(index).toContain('integrateHooks: () => runGit')
  })
  // Phase 11 measurement: a Host started on a profile with work under way records it before anything changes.
  it('feeds it the loaded state once, when the Host first loads it', () => {
    const index = read('index.ts')
    // Each on its own (review M4): a driver pass that throws does not cost the recorder the loaded state.
    expect(index).toMatch(/onLoaded: \(\) => \{\s*try \{\s*wiring\?\.orchHooks\?\.onLoaded\?\.\(\)\s*\} catch[\s\S]{0,160}?\}\s*runGit\?\.onState\(orch\.state\(\)\)/)
    // The load stays lazy (createHostOrch): index.ts never asks for it at its start. Its five `orch.ready()` are each
    // made only when something needs the state as a command does: the notification wording's (plugin 3c final review
    // M3), when a notification plugin is sent a Job's notification, the Credentials list's projects (credentials
    // design C9), when the list is asked for, the findings' (lifecycle design §8), when they are asked for, the project
    // of a session (Mobile M1 design §9), when an event of one is recorded, and the projects a phone may be given (§11),
    // when a person manages their phones.
    expect(index.match(/orch\.ready\(\)/g) ?? []).toHaveLength(5)
    expect(index).toMatch(/createHostSessionEvents\(\{[\s\S]{0,400}?projectOf: async \(session\) => \{\s*await orch\.ready\(\)/)
    expect(index).toMatch(/createPhoneAdmin\(\{[\s\S]{0,500}?projects: async \(\) => \{\s*await orch\.ready\(\)/)
    expect(index).toMatch(/notify: hostNotifier\(\{[\s\S]{0,400}?orch: \{ ready: \(\) => orch\.ready\(\)/)
    expect(index).toMatch(/createHostCredentials\(\{[\s\S]{0,300}?projects: async \(\) => \{\s*await orch\.ready\(\)/)
    expect(index).toMatch(/createHostFindings\(\{[\s\S]{0,200}?orchState: async \(\) => \{\s*await orch\.ready\(\)/)
  })
  it('the one merge path tells it before and after', () => {
    const wt = read('worktrees.ts')
    const merge = wt.slice(wt.indexOf('const integrateInto = async'), wt.indexOf('return result', wt.indexOf('const integrateInto = async')))
    expect(merge.indexOf('beforeIntegrate')).toBeGreaterThan(-1)
    expect(merge.indexOf('beforeIntegrate')).toBeLessThan(merge.indexOf('integrateWorktrees('))
    expect(merge.indexOf('afterIntegrate')).toBeGreaterThan(merge.indexOf('integrateWorktrees('))
  })
})
