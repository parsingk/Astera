// Phase 6's two Host reads for a remote Jobs view (remote runtime design §2.7, X1-05): `jobs-view` folds a project's
// Jobs with this Runtime's own rules and facts, and `runs-timeline` pages a Run's timeline with the journal's rows.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHostOrch } from './orch'
import { closeDispatch, createJob, createTask, emptyState, openDispatch, startJobRun, type OrchState } from '../core/orchestration/state'
import type { OrchCaller } from '../core/host/orchProtocol'
import type { JobEvent } from '../core/types'
import { foldsPathCase } from '../core/files/paths'
import { writeAgentProfiles } from '../core/agentProfiles/store'
import type { SessionTurn } from './sessions'
import { needsPersonFromTurn } from './remoteReads'

const NOW = '2026-10-08T00:00:00.000Z'
let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-remote-reads-'))
})
afterEach(async () => fs.rm(dir, { recursive: true, force: true }))

/** A state with the given projects and one started Job per entry of `jobs` (objective, folder). */
const stateWith = (projects: Array<{ id: string; path: string }>, jobs: Array<{ objective: string; cwd: string }>): OrchState => {
  let s: OrchState = { ...emptyState(), projects: projects.map((p) => ({ id: p.id, name: p.id, path: p.path, addedAt: NOW })) } as OrchState
  for (const j of jobs) {
    const made = createJob(s, { objective: j.objective, cwd: j.cwd }, NOW)
    if (!made.ok) throw new Error(made.error)
    const run = startJobRun(made.state, made.value.id, NOW)
    if (!run.ok) throw new Error(run.error)
    const task = createTask(run.state, { runId: run.value.id, title: 't', spec: 's', deps: [] }, NOW)
    if (!task.ok) throw new Error(task.error)
    s = task.state
  }
  return s
}

type HoldNow = NonNullable<Parameters<typeof createHostOrch>[0]['holdNow']>
const host = async (
  state: OrchState,
  o: { journal?: (runId: string) => JobEvent[]; alive?: string[]; turn?: (id: string) => Promise<SessionTurn | null>; holdNow?: HoldNow } = {}
) => {
  await fs.writeFile(path.join(dir, 'orchestration.json'), JSON.stringify(state), 'utf8')
  const orch = createHostOrch({
    profileDir: dir,
    version: '9.9.9',
    now: () => NOW,
    hostStartedAt: () => NOW,
    runningSessions: () => 0,
    aliveSessionIds: () => new Set(o.alive ?? []),
    act: async () => ({}),
    hasApp: () => false,
    onState: () => {},
    log: () => {},
    ...(o.holdNow ? { holdNow: o.holdNow } : {}),
    ...(o.journal ? { journal: { committed: () => {}, loaded: () => {}, append: () => ({ status: 200, body: {} }), reload: async () => ({ enabled: true, writer: true }), timeline: (runId: string) => o.journal!(runId) } } : {}),
    sessions: { listSessions: async () => [], readSession: async () => ({ cols: 80, rows: 24, screen: [], scrollback: [] }), sendSession: async () => {}, readChat: async () => [], sendChat: async () => {}, serial: (_id, run) => run(), ...(o.turn ? { sessionTurn: o.turn } : {}) }
  })
  const controller: OrchCaller = { role: 'controller', principal: { clientId: 'c1', name: 'laptop', permission: 'read-only' }, toOthers: () => {} } as OrchCaller
  const ask = (cmd: string, args: Record<string, unknown>, from: OrchCaller = controller) => orch.call({ cmd, args, sessionId: '', from })
  return { orch, ask }
}

const objectives = (body: unknown): string[] =>
  ((body as { snapshot: { runs: Array<{ objective: string }> } }).snapshot.runs.map((r) => r.objective)).sort()

describe('jobs-view (remote runtime design §2.7, X1-05)', () => {
  it("folds a project's Jobs on the Runtime, and a controller may ask", async () => {
    const h = await host(stateWith([{ id: 'p1', path: '/srv/repo' }], [{ objective: 'in repo', cwd: '/srv/repo' }, { objective: 'elsewhere', cwd: '/srv/other' }]))
    const r = await h.ask('jobs-view', { project: 'p1' })
    expect(r.status).toBe(200)
    expect(objectives(r.body)).toEqual(['in repo'])
  })

  // Remote governance R8-2 (design §5.3, ruling R7-3): the name of the controller whose revoke paused a schedule is for
  // this Runtime's own app and CLI. A controller's view is folded from the sanitized state, so it never carries it
  it('a controller is not told whose revoke paused a schedule, while the local view is', async () => {
    let s: OrchState = emptyState()
    const made = createJob(s, { objective: 'nightly', cwd: '/srv/loose', schedule: { kind: 'daily', time: '09:00' } }, NOW)
    if (!made.ok) throw new Error(made.error)
    s = {
      ...made.state,
      jobs: made.state.jobs.map((j) => ({ ...j, paused: true, pausedBy: { reason: 'controller-revoked' as const, clientId: 'cli_9', name: 'old laptop', at: NOW } }))
    }
    const h = await host(s)
    const rowOf = (body: unknown) => (body as { snapshot: { runs: Array<{ objective: string; paused?: boolean; pausedRevokedFrom?: string }> } }).snapshot.runs[0]
    const remote = await h.ask('jobs-view', { project: 'unregistered' })
    expect(rowOf(remote.body)).toMatchObject({ objective: 'nightly', paused: true })
    expect('pausedRevokedFrom' in rowOf(remote.body)).toBe(false)
    expect(JSON.stringify(remote.body)).not.toContain('old laptop')
    const local = await h.ask('jobs-view', { project: 'unregistered' }, { role: 'cli', toOthers: () => {} } as OrchCaller)
    expect(rowOf(local.body)).toMatchObject({ paused: true, pausedRevokedFrom: 'old laptop' })
  })

  // G7b (Review Focus 4): a Runtime's lifecycle Run shows the same GitHub block in the controller's window
  it("carries a lifecycle Run's GitHub side, as the local fold does", async () => {
    const s = stateWith([{ id: 'p1', path: '/srv/repo' }], [{ objective: 'carried', cwd: '/srv/repo' }])
    const gs = { binding: { repository: 'o/r', number: 12, url: 'https://github.com/o/r/pull/12', baseBranch: 'develop', headBranch: 'u/a', createdByAstera: true, boundAt: NOW }, log: [], seq: 0 }
    const withGithub = {
      ...s,
      jobs: s.jobs.map((j) => ({ ...j, github: { ci: { mode: 'required' as const }, autoRerunInfrastructureFailures: true, maxInfrastructureReruns: 2, ciWaitMinutes: 90 } })),
      runs: s.runs.map((r) => ({ ...r, githubState: gs }))
    } as OrchState
    const r = await (await host(withGithub)).ask('jobs-view', { project: 'p1' })
    const row = (r.body as { snapshot: { runs: Array<{ github?: { state: string; pr?: { number: number } } }> } }).snapshot.runs[0]
    expect(row.github).toMatchObject({ state: 'pr-bound', pr: { number: 12 } })
  })

  it('lists a Job whose folder is no registered project under unregistered, and only there', async () => {
    const h = await host(stateWith([{ id: 'p1', path: '/srv/repo' }], [{ objective: 'in repo', cwd: '/srv/repo' }, { objective: 'loose', cwd: '/srv/other' }]))
    expect(objectives((await h.ask('jobs-view', { project: 'unregistered' })).body)).toEqual(['loose'])
  })

  it("two roots that differ by case follow this Runtime's own path rule", async () => {
    const h = await host(
      stateWith([{ id: 'upper', path: '/srv/Repo' }, { id: 'lower', path: '/srv/repo' }], [{ objective: 'upper job', cwd: '/srv/Repo' }, { objective: 'lower job', cwd: '/srv/repo' }])
    )
    const upper = objectives((await h.ask('jobs-view', { project: 'upper' })).body)
    // The Runtime's own rule (review I2): Windows and macOS fold case, Linux does not.
    if (foldsPathCase()) expect(upper).toEqual(['lower job', 'upper job'])
    else expect(upper).toEqual(['upper job'])
  })

  it('an unknown project is 404', async () => {
    const h = await host(stateWith([], []))
    expect((await h.ask('jobs-view', { project: 'nope' })).status).toBe(404)
  })

  // Lifecycle design §5: a schedule whose agent profile is archived waits, and the controller's row says which, from
  // this Runtime's own profile store; a store that cannot be read says none (the fire is the gate)
  it("carries a schedule's archived profiles from this Runtime's store", async () => {
    const base = stateWith([{ id: 'p1', path: '/srv/repo' }], [])
    const made = createJob(base, { objective: 'nightly', cwd: '/srv/repo', schedule: { kind: 'daily', time: '09:00' }, agentProfileId: 'ap_1' }, NOW)
    if (!made.ok) throw new Error(made.error)
    const archived = { id: 'ap_1', name: 'p1', status: 'archived' as const, accountIds: ['acc_1'], mcpExclude: [], permission: 'inherit' as const, sandbox: false, createdAt: NOW, updatedAt: NOW }
    await writeAgentProfiles(dir, { version: 1, profiles: [archived] })
    const rowOf = (body: unknown) => (body as { snapshot: { runs: Array<{ objective: string; archivedProfiles?: string[] }> } }).snapshot.runs.find((r) => r.objective === 'nightly')!
    const h = await host(made.state)
    expect(rowOf((await h.ask('jobs-view', { project: 'p1' })).body).archivedProfiles).toEqual(['p1'])
    await fs.writeFile(path.join(dir, 'agent-profiles.json'), '{ damaged', 'utf8')
    const damaged = await h.ask('jobs-view', { project: 'p1' })
    expect(damaged.status).toBe(200)
    expect('archivedProfiles' in rowOf(damaged.body)).toBe(false)
  })
})

describe('runs-timeline (remote runtime design Phase 6)', () => {
  it('pages the newest events first, with the journal rows, and a cursor for older ones', async () => {
    const s = stateWith([], [{ objective: 'j', cwd: '/srv/repo' }])
    const runId = s.runs[0].id
    const journal = Array.from({ length: 5 }, (_, i): JobEvent => ({ at: `2026-10-08T01:00:0${i}.000Z`, kind: 'recovery', text: `row ${i}` }) as unknown as JobEvent)
    const h = await host(s, { journal: () => journal })
    const first = await h.ask('runs-timeline', { runId, limit: 3 })
    expect(first.status).toBe(200)
    const p1 = first.body as { events: Array<{ text?: string }>; nextCursor: number | null }
    expect(p1.events.map((e) => e.text)).toEqual(['row 2', 'row 3', 'row 4'])
    expect(p1.nextCursor).toBe(3)
    const older = (await h.ask('runs-timeline', { runId, limit: 3, cursor: 3 })).body as { events: unknown[]; nextCursor: number | null }
    expect(older.events.length).toBeGreaterThan(0)
  })

  it('an unknown run is 404', async () => {
    const h = await host(stateWith([], []))
    expect((await h.ask('runs-timeline', { runId: 'run_nope' })).status).toBe(404)
  })
})

// Phase 6 review I6: the journal rows are rendered in the language the controller asks for.
describe('runs-timeline language', () => {
  it('passes the asked language to the journal rows', async () => {
    const { runsTimelineOf } = await import('./remoteReads')
    const s = stateWith([], [{ objective: 'j', cwd: '/srv/repo' }])
    const langs: string[] = []
    runsTimelineOf(s, { runId: s.runs[0].id, lang: 'ko' }, {
      aliveSessionIds: new Set(), worktrees: [], nextFireOf: () => null, exists: () => true,
      journalTimeline: (_id, _st, lang) => (langs.push(String(lang)), [])
    })
    expect(langs).toEqual(['ko'])
  })
})

// Phase 6 review minors, all fixed in place rather than deferred.
describe('jobs-view and runs-timeline, review minors', () => {
  it('a Job in a subfolder of a project is listed under that project, never under unregistered (jobInProject)', async () => {
    const h = await host(stateWith([{ id: 'p1', path: '/srv/repo' }], [{ objective: 'root', cwd: '/srv/repo' }, { objective: 'sub', cwd: '/srv/repo/pkg' }, { objective: 'loose', cwd: '/srv/other' }]))
    expect(objectives((await h.ask('jobs-view', { project: 'p1' })).body)).toEqual(['root', 'sub'])
    expect(objectives((await h.ask('jobs-view', { project: 'unregistered' })).body)).toEqual(['loose'])
  })

  it("a schedule's next fire is shown when this Host does not drive it (the app on that machine does)", async () => {
    const made = createJob(stateWith([{ id: 'p1', path: '/srv/repo' }], []), { objective: 'nightly', cwd: '/srv/repo', schedule: { kind: 'interval', minutes: 60 } }, NOW)
    if (!made.ok) throw new Error(made.error)
    const h = await host(made.state)
    const runs = ((await h.ask('jobs-view', { project: 'p1' })).body as { snapshot: { runs: Array<{ objective: string; nextFireAt?: number }> } }).snapshot.runs
    expect(runs.find((r) => r.objective === 'nightly')?.nextFireAt).toBe(Date.parse(NOW) + 60 * 60_000)
  })

  it("answers with this Host's state version, so the view's version is the Runtime's own", async () => {
    const h = await host(stateWith([{ id: 'p1', path: '/srv/repo' }], []))
    expect(typeof ((await h.ask('jobs-view', { project: 'p1' })).body as { version?: unknown }).version).toBe('number')
  })

  it('a worktree folder deleted from disk is not counted, one that is there is', async () => {
    let s = stateWith([{ id: 'p1', path: '/srv/repo' }], [{ objective: 'j', cwd: '/srv/repo' }])
    const gone = path.join(dir, 'wt-gone')
    for (const cwd of [gone, dir]) {
      const d = openDispatch(s, { taskId: s.tasks[0].id, provider: 'claude', accountId: 'a', sessionId: `ses_${s.dispatches.length}`, cwd, specPath: 's' }, NOW)
      if (!d.ok) throw new Error(d.error)
      s = d.state
      const c = closeDispatch(s, { sessionId: d.value.sessionId, exitCode: 1 }, NOW)
      if (!c.ok) throw new Error(c.error)
      s = c.state
    }
    const h = await host(s)
    const row = ((await h.ask('jobs-view', { project: 'p1' })).body as { snapshot: { runs: Array<{ worktrees?: string[] }> } }).snapshot.runs[0]
    expect(row.worktrees).toEqual([dir])
  })

  it('a session the Host still holds keeps its link in the timeline, a gone one does not', async () => {
    let s = stateWith([], [{ objective: 'j', cwd: '/srv/repo' }])
    const d = openDispatch(s, { taskId: s.tasks[0].id, provider: 'claude', accountId: 'a', sessionId: 'ses_live', cwd: '/srv/repo', specPath: 's' }, NOW)
    if (!d.ok) throw new Error(d.error)
    s = d.state
    const linked = async (alive: string[]): Promise<string[]> => {
      const h = await host(s, { alive })
      const body = (await h.ask('runs-timeline', { runId: s.runs[0].id })).body as { events: Array<{ sessionId?: string }> }
      return body.events.flatMap((e) => (e.sessionId ? [e.sessionId] : []))
    }
    expect(await linked(['ses_live'])).toContain('ses_live')
    expect(await linked([])).toEqual([])
  })

  it('the older page is exactly the events before the newest page', async () => {
    const s = stateWith([], [{ objective: 'j', cwd: '/srv/repo' }])
    const runId = s.runs[0].id
    const journal = Array.from({ length: 5 }, (_, i): JobEvent => ({ at: `2026-10-08T01:00:0${i}.000Z`, kind: 'recovery', text: `row ${i}` }) as unknown as JobEvent)
    const h = await host(s, { journal: () => journal })
    const all = ((await h.ask('runs-timeline', { runId, limit: 1000 })).body as { events: unknown[] }).events
    const newest = ((await h.ask('runs-timeline', { runId, limit: 3 })).body as { events: unknown[] }).events
    const older = ((await h.ask('runs-timeline', { runId, limit: 1000, cursor: 3 })).body as { events: unknown[]; nextCursor: number | null })
    expect([...older.events, ...newest]).toEqual(all)
    expect(older.nextCursor).toBeNull()
  })

  it("says when the journal was busy, so the controller asks again (the local detail's rule)", async () => {
    const { runsTimelineOf } = await import('./remoteReads')
    const s = stateWith([], [{ objective: 'j', cwd: '/srv/repo' }])
    const facts = { aliveSessionIds: new Set<string>(), worktrees: [], nextFireOf: () => null, exists: () => true, journalTimeline: () => [] }
    expect((runsTimelineOf(s, { runId: s.runs[0].id }, { ...facts, journalBusy: () => true }).body as { journalBusy?: boolean }).journalBusy).toBe(true)
    expect((runsTimelineOf(s, { runId: s.runs[0].id }, facts).body as { journalBusy?: boolean }).journalBusy).toBe(false)
  })
})

// R3 gap 1 (2026-12-22 design): a remote app sees which workers wait on a person, read from each open attempt's turn
describe('jobs-view: a worker waiting on a person', () => {
  it('reads a waiting turn as the kind of answer it needs', () => {
    expect(needsPersonFromTurn({ alive: true, state: 'waiting', prompt: 'question' })).toBe('question')
    expect(needsPersonFromTurn({ alive: true, state: 'waiting', prompt: 'permission' })).toBe('permission')
    expect(needsPersonFromTurn({ alive: true, state: 'waiting', prompt: null })).toBe('input')
    expect(needsPersonFromTurn({ alive: true, state: 'working', prompt: null })).toBeNull()
    expect(needsPersonFromTurn({ alive: false, state: 'waiting', prompt: 'question' })).toBeNull()
    expect(needsPersonFromTurn(null)).toBeNull()
  })

  /** Two Jobs in /srv/repo, each Task with an open attempt in session s1 and s2. */
  const twoOpen = (): OrchState => {
    let s = stateWith([{ id: 'p1', path: '/srv/repo' }], [{ objective: 'one', cwd: '/srv/repo' }, { objective: 'two', cwd: '/srv/repo' }])
    for (const [i, t] of s.tasks.entries()) {
      const d = openDispatch(s, { taskId: t.id, provider: 'claude', accountId: 'a', sessionId: `s${i + 1}`, cwd: '/srv/repo', specPath: 's' }, NOW)
      if (!d.ok) throw new Error(d.error)
      s = d.state
    }
    return s
  }
  const marks = (body: unknown): Record<string, unknown> =>
    Object.fromEntries(
      (body as { snapshot: { runs: Array<{ objective: string; tasks: Array<{ needsPerson?: unknown }> }> } }).snapshot.runs.map((r) => [r.objective, r.tasks[0].needsPerson ?? null])
    )

  it('asks the turn of each open attempt once and marks only the one that waits', async () => {
    const asked: string[] = []
    const h = await host(twoOpen(), {
      alive: ['s1', 's2'],
      turn: async (id) => {
        asked.push(id)
        return id === 's1' ? { alive: true, state: 'waiting', prompt: 'question' } : { alive: true, state: 'working', prompt: null }
      }
    })
    const r = await h.ask('jobs-view', { project: 'p1' })
    expect(r.status).toBe(200)
    expect(marks(r.body)).toEqual({ one: { kind: 'question' }, two: null })
    expect(asked.sort()).toEqual(['s1', 's2'])
  })

  it('marks none when the turn read throws', async () => {
    const h = await host(twoOpen(), { alive: ['s1', 's2'], turn: async () => Promise.reject(new Error('gone')) })
    const r = await h.ask('jobs-view', { project: 'p1' })
    expect(r.status).toBe(200)
    expect(marks(r.body)).toEqual({ one: null, two: null })
  })

  // A Codex terminal has no hook events and a chat no pty, so their turn reads unknown or null: never a mark
  it('does not mark a session whose turn is unknown', async () => {
    const h = await host(twoOpen(), { alive: ['s1', 's2'], turn: async (id) => (id === 's1' ? { alive: true, state: 'unknown', prompt: null } : null) })
    expect(marks((await h.ask('jobs-view', { project: 'p1' })).body)).toEqual({ one: null, two: null })
  })
})

// Remote short resources design §5.3: the view says what the Runtime holds back and why, so the window need not ask twice
describe('jobs-view: what the Runtime holds back', () => {
  const DISK = { why: 'disk' as const, free: 3 * 1024 ** 3, keep: 5 * 1024 ** 3 }
  const LIMIT = { why: 'limit' as const, limit: 6, open: 6 }
  const two = (): OrchState => stateWith([{ id: 'p1', path: '/srv/repo' }], [{ objective: 'in repo', cwd: '/srv/repo' }, { objective: 'elsewhere', cwd: '/srv/other' }])
  const runOf = (s: OrchState, cwd: string): string => s.runs.find((r) => s.jobs.find((j) => j.id === r.jobId)?.cwd === cwd)!.id
  const snapshotOf = (body: unknown) => (body as { snapshot: { hold?: unknown; held?: Record<string, number>; away?: string[] } }).snapshot

  it('carries the reason and, per Run the view shows, how many work agents wait', async () => {
    const s = two()
    const here = runOf(s, '/srv/repo')
    const there = runOf(s, '/srv/other')
    const h = await host(s, { holdNow: async () => ({ hold: DISK, held: { [here]: 2, [there]: 1 }, n: 3 }) })
    const r = await h.ask('jobs-view', { project: 'p1' })
    expect(snapshotOf(r.body).hold).toEqual(DISK)
    expect(snapshotOf(r.body).held).toEqual({ [here]: 2 })
    const loose = await h.ask('jobs-view', { project: 'unregistered' })
    expect(snapshotOf(loose.body).hold).toEqual(DISK)
    expect(snapshotOf(loose.body).held).toEqual({ [there]: 1 })
  })

  it('names the Runs it shows that wait for the computer that handed them over', async () => {
    const s = two()
    const here = runOf(s, '/srv/repo')
    const there = runOf(s, '/srv/other')
    const h = await host(s, { holdNow: async () => ({ hold: null, held: {}, n: 0, away: [there, here] }) })
    expect(snapshotOf((await h.ask('jobs-view', { project: 'p1' })).body).away).toEqual([here])
    const none = await host(s, { holdNow: async () => ({ hold: null, held: {}, n: 0, away: ['run_gone'] }) })
    expect('away' in snapshotOf((await none.ask('jobs-view', { project: 'p1' })).body)).toBe(false)
  })

  it('a short disk is said with nothing waiting, and then there is no count', async () => {
    const h = await host(two(), { holdNow: async () => ({ hold: DISK, held: {}, n: 0 }) })
    const snap = snapshotOf((await h.ask('jobs-view', { project: 'p1' })).body)
    expect(snap.hold).toEqual(DISK)
    expect('held' in snap).toBe(false)
  })

  it('the limit is said with what waits for it', async () => {
    const s = two()
    const here = runOf(s, '/srv/repo')
    const h = await host(s, { holdNow: async () => ({ hold: LIMIT, held: { [here]: 4 }, n: 4 }) })
    expect(snapshotOf((await h.ask('jobs-view', { project: 'p1' })).body)).toMatchObject({ hold: LIMIT, held: { [here]: 4 } })
  })

  it('carries neither with nothing held, on a Host with no gate, and when the gate cannot be read', async () => {
    const none = await host(two(), { holdNow: async () => ({ hold: null, held: {}, n: 0 }) })
    const bare = await host(two())
    const broken = await host(two(), { holdNow: async () => Promise.reject(new Error('EIO')) })
    for (const h of [none, bare, broken]) {
      const r = await h.ask('jobs-view', { project: 'p1' })
      expect(r.status).toBe(200)
      expect('hold' in snapshotOf(r.body)).toBe(false)
      expect('held' in snapshotOf(r.body)).toBe(false)
    }
  })
})
