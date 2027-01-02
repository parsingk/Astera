// What a paired phone reads through this Host's own commands (Mobile M1 design §8), every row of its table over a state of
// two projects: one it was given, and one whose every text, id and path carries SECRET-B.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HostSession } from '../core/orchestration/command'
import { permissionText } from '../core/orchestration/exec/permissionText'
import type { PhoneGrant } from '../core/remote/phoneGrant'
import { PHONE_COMMANDS } from '../core/host/phoneGate'
import { CONTENT, MINE, NESTED, phoneTestState, SECRET, THEIRS, type Side } from '../core/host/phoneTestState'
import { removeFixture } from '../core/testFixtures'
import { tempDir } from '../core/worktrees/testRepo'
import { createEventRing, type EventRing } from '../core/events/eventRing'
import { createHostOrch } from './orch'

const NOW = '2026-12-29T00:00:00.000Z'
const all: PhoneGrant = { actions: ['reply', 'approve', 'control', 'start'], projects: [MINE.project], namesOnly: false }
const names: PhoneGrant = { ...all, namesOnly: true }

let dir: string
let roots: { mine: string; theirs: string }
let orch: ReturnType<typeof createHostOrch>
let asked: string[]
let glanced: string[]
/** What another computer was asked for, by the key of the work it was given. */
let away: unknown[]
const LATER = '2026-12-30T09:00:00.000Z'
let ring: EventRing
let sessions: HostSession[]
/** The folders whose commit was read. */
let looked: string[]
/** Done while Git is read. */
let meanwhile: (() => Promise<unknown>) | null

const row = (id: string, cwd: string | null, over: Partial<HostSession> = {}): HostSession => ({ id, kind: 'terminal', title: `${cwd} title`, accountId: 'acc_1', cwd, alive: true, state: 'waiting', ptyId: `pty_${id}`, ...over })

beforeEach(async () => {
  dir = await tempDir('astera-phone-reads-')
  roots = { mine: path.join(dir, 'a'), theirs: path.join(dir, SECRET) }
  for (const [root, text] of [[roots.mine, CONTENT], [roots.theirs, SECRET], [path.join(roots.mine, `${SECRET}-inner`), SECRET]] as const) {
    await fs.mkdir(root, { recursive: true })
    for (const f of ['shot.png', 'clip.mp4', 'notes.ts', '.env']) await fs.writeFile(path.join(root, f), `${text} ${f}`)
  }
  await fs.writeFile(path.join(dir, 'orchestration.json'), JSON.stringify(phoneTestState(roots)))
  sessions = [
    row(MINE.worker, 'E:/wt/one'),
    row(MINE.coordinator, roots.mine),
    row('term_plain_a', roots.mine),
    row('term_tree_a', path.join(dir, 'trees', 'a')),
    row(THEIRS.worker, roots.theirs),
    row(`term_tree_${SECRET}`, path.join(roots.mine, 'trees', SECRET)),
    row(`term_nested_${SECRET}`, path.join(roots.mine, `${SECRET}-inner`)),
    row(`term_nowhere_${SECRET}`, 'E:/nowhere'),
    row(`term_homeless_${SECRET}`, null)
  ]
  asked = []
  glanced = []
  away = []
  looked = []
  meanwhile = null
  ring = createEventRing({ boot: '0123456789ab', retainEvents: 100, retainChars: 1_000_000 })
  ring.append(
    [
      { type: 'question.created', projectId: MINE.project, jobId: MINE.job, runId: MINE.run, taskId: MINE.task, payload: { question: `${CONTENT} asks` } },
      { type: 'session.input_needed', projectId: MINE.project, sessionId: MINE.worker, payload: { session: { id: MINE.worker, title: `${CONTENT} title` } } },
      { type: 'run.started', projectId: THEIRS.project, jobId: THEIRS.job, runId: THEIRS.run, payload: { id: THEIRS.run } },
      { type: 'session.input_needed', sessionId: `term_homeless_${SECRET}`, payload: {} }
    ],
    NOW
  )
  orch = createHostOrch({
    profileDir: dir,
    version: '9.9.9',
    now: () => NOW,
    hostStartedAt: () => NOW,
    runningSessions: () => sessions.length,
    aliveSessionIds: () => new Set(sessions.map((s) => s.id)),
    act: async () => ({}),
    hasApp: () => false,
    onState: () => {},
    log: () => {},
    sessions: {
      listSessions: async () => sessions,
      sessionById: async (id: string) => sessions.find((s) => s.id === id) ?? null,
      readSession: async () => ({ cols: 80, rows: 24, screen: [SECRET], scrollback: [] }),
      sendSession: async () => {},
      readChat: async () => [],
      sendChat: async () => {},
      serial: (_id: string, run: () => Promise<unknown>) => run(),
      sessionTurn: async () => ({ alive: true, state: 'waiting', prompt: 'permission' })
    } as never,
    worktrees: {
      call: async () => ({ status: 501, body: {} }),
      list: () => [
        { id: 'w1', repoPath: roots.mine, path: path.join(dir, 'trees', 'a'), name: 'a', branch: 'x/a', baseRef: 'main', createdAt: NOW },
        { id: 'w2', repoPath: roots.theirs, path: path.join(roots.mine, 'trees', SECRET), name: SECRET, branch: `x/${SECRET}`, baseRef: 'main', createdAt: NOW }
      ]
    } as never,
    remoteSessions: {
      read: async (cmd: string, args: Record<string, unknown>) => {
        asked.push(`${cmd} ${args.id}`)
        if (cmd === 'sessions-models') return { status: 200, body: { model: 'opus', effort: 'high', models: [{ id: 'opus', name: 'Opus 5.6' }] } }
        return cmd === 'sessions-facts'
          ? { status: 200, body: { id: args.id, alive: true, status: 'waiting', prompt: 'permission', usage: null, model: 'opus', proc: 'q1', sources: { status: 'hooks' }, requests: [{ id: 'q1', kind: 'approval', title: `${CONTENT} command`, decisions: ['allow', 'deny'] }], asking: { tool: 'Bash', command: `${CONTENT} rm` }, acp: { cwd: SECRET } } }
          : { status: 200, body: { turns: [{ role: 'user', text: `${CONTENT} said` }], from: 0, more: false, available: true } }
      },
      change: async () => null,
      glance: async (s: HostSession) => {
        glanced.push(s.id)
        return s.id === 'term_plain_a' ? {} : { last: `${s.id.includes(SECRET) ? SECRET : CONTENT} last`, lastAt: NOW }
      },
      turn: async (s: HostSession) => ({ status: s.id === 'term_plain_a' ? ('working' as const) : ('waiting' as const), prompt: s.id === MINE.worker ? ('permission' as const) : null }),
      dispose: () => {}
    } as never,
    rolling: { stateOf: (id: string) => (id === 'term_tree_a' ? { sessionId: id, state: 'waiting', nextRetryAt: LATER } : null) } as never,
    changes: {
      read: async (repo: string) => (await meanwhile?.(), [{ id: repo === roots.mine ? 'f1' : `f_${SECRET}`, path: repo === roots.mine ? `${CONTENT}.ts` : `${SECRET}.ts`, status: 'modified', added: 1, removed: 0 }]) as never,
      diff: async () => ({ diff: `+${CONTENT}`, truncated: false }),
      state: async (folder: string) => (looked.push(folder), { head: 'bbb', clean: true }),
      isAncestor: async () => true
    },
    journal: { committed: () => {}, loaded: () => {}, append: () => {}, reload: async () => {}, timeline: (id: string) => [{ at: NOW, kind: 'note', text: `${id === MINE.run ? CONTENT : SECRET} journal` }] } as never,
    spentTokens: () => [],
    events: { ...ring, committed: () => {} },
    accountsUsage: { read: async () => ({ accounts: [{ id: 'acc_1', name: 'work', provider: 'claude' as const, session: { usedPercent: 10, resetsAt: null }, weekly: null, readAt: NOW }] }) },
    accountModels: {
      read: async (id: string) => {
        if (id === 'acc_out') throw new Error('not logged in')
        return id === 'acc_1' ? { model: 'opus', effort: 'high', models: [{ id: 'opus', name: 'Opus 5.6', default: true }] } : null
      }
    } as never,
    agents: {
      command: async ({ withState }: { withState?: boolean }) => ({
        status: 200,
        body: [
          { agentId: 'claude', name: 'Claude Code', path: `C:/${SECRET}`, instances: [{ kind: 'account', provider: 'claude', accountIds: ['acc_1'] }] },
          {
            agentId: 'github-copilot-cli',
            name: 'GitHub Copilot',
            path: `C:/${SECRET}/copilot`,
            instances: [{ kind: 'external', id: 'ext_0000a9a9', name: 'My Copilot', command: `C:/${SECRET}/copilot`, args: [SECRET], env: [{ name: SECRET, secret: true }], trusted: true, ...(withState ? { state: 'ready' } : {}) }]
          }
        ]
      })
    } as never,
    computers: { media: async (work: { key: string }, cmd: string, args: unknown) => (away.push([work.key, cmd, args]), { status: 200, body: cmd === 'placements-media' ? { total: 1, cut: false, files: [{ rel: 'out/intro.mp4', kind: 'video', size: 9, mtimeMs: 1 }] } : { offset: 0 } }) } as never,
    holdNow: async () => ({ hold: null, held: { [MINE.run]: 1, [THEIRS.run]: 2 }, n: 3, away: [MINE.run, THEIRS.run] }),
    blockedSessions: () => new Map([[THEIRS.worker, { reason: 'login' as never, since: NOW }]]),
    overview: async () => ({ at: 1, startedAt: NOW, platform: 'win32', cpu: { percent: 3, cores: 8 }, memory: { total: 2, available: 1 }, disk: { free: 1, total: 2, where: 'astera' }, jobContinuity: true, appAttached: true, counts: { runs: 1 }, rowUsage: true, rows: [{ title: SECRET }], checks: [{ text: SECRET }], waiting: { n: 4, hold: null }, logs: { bytes: 9 } }) as never,
    serverRuns: { runs: {}, tests: {}, loginPath: {}, probe: { probe: async () => ({ duration: 1, width: 2, height: 3 }) } } as never
  })
})
afterEach(() => removeFixture(dir))

const from = (grant: PhoneGrant) => ({ role: 'controller' as const, principal: { clientId: 'ph_1', name: 'phone', permission: 'read-only' as const, kind: 'person' as const, phone: grant }, toOthers: () => {} })
const ask = (cmd: string, args: Record<string, unknown> = {}, grant = all, over: Record<string, unknown> = {}): Promise<{ status: number; body: unknown }> => orch.call({ cmd, args, sessionId: '', from: from(grant), ...over })

/** For every read of the table: what it is asked with, for one project's records. `null` when it names none. */
const READS: Record<string, ((s: Side) => Record<string, unknown>) | null> = {
  'projects-list': null,
  'jobs-list': (s) => ({ project: s.project }),
  'jobs-get': (s) => ({ id: s.job }),
  'jobs-view': (s) => ({ project: s.project }),
  'runs-list': (s) => ({ job: s.job }),
  'runs-get': (s) => ({ id: s.run }),
  'runs-timeline': (s) => ({ runId: s.run }),
  'runs-completion': (s) => ({ id: s.run }),
  'runs-checks': (s) => ({ id: s.run }),
  'tasks-list': (s) => ({ run: s.run }),
  'tasks-get': (s) => ({ id: s.task }),
  'questions-list': (s) => ({ run: s.run }),
  'questions-get': (s) => ({ id: s.question }),
  'sessions-list': (s) => ({ project: s.project }),
  'sessions-facts': (s) => ({ id: s.worker }),
  'sessions-models': (s) => ({ id: s.worker }),
  'requests-show': null,
  'runtime-overview': null,
  'events-poll': null,
  'activity-list': null,
  'accounts-usage': null,
  'accounts-models': null,
  'agents-list': null,
  'runs-report': (s) => ({ id: s.run }),
  'runs-changed-files': (s) => ({ id: s.run }),
  'runs-diff': (s) => ({ id: s.run, file: 'f1' }),
  'tasks-result': (s) => ({ id: s.task }),
  'tasks-check-output': (s) => ({ id: s.task }),
  'tasks-media': (s) => ({ id: s.task }),
  'tasks-media-chunk': (s) => ({ id: s.task, file: 'clip.mp4', offset: 0, length: 100 }),
  'sessions-conversation': (s) => ({ id: s.worker }),
  'sessions-media': (s) => ({ id: s.coordinator, file: 'clip.mp4' }),
  'sessions-media-chunk': (s) => ({ id: s.coordinator, file: 'clip.mp4', offset: 0, length: 100 }),
  'files-image': (s) => ({ root: s.project, path: 'shot.png' }),
  'files-chunk': (s) => ({ root: s.project, path: 'clip.mp4', offset: 0, length: 100 }),
  'media-probe': (s) => ({ root: s.project, path: 'clip.mp4' })
}
const reads = Object.entries(PHONE_COMMANDS).filter(([, c]) => c.action === 'see')
const wholly = (cmd: string): Record<string, unknown> => (cmd === 'requests-show' ? { id: 'r-1' } : cmd === 'accounts-models' ? { account: 'acc_1' } : {})
/** An answer without the ids the phone itself sent, which a refusal says back. */
const without = (body: unknown, args: Record<string, unknown>): string => Object.values(args).reduce<string>((t, v) => (typeof v === 'string' ? t.replaceAll(v, '<asked>') : t), JSON.stringify(body))

describe('the models of an account', () => {
  it('are said, and an account that is not there or could not be asked is told apart', async () => {
    expect(await ask('accounts-models', { account: 'acc_1' })).toEqual({ status: 200, body: { model: 'opus', effort: 'high', models: [{ id: 'opus', name: 'Opus 5.6', default: true }] } })
    expect((await ask('accounts-models', { account: 'acc_9' })).status).toBe(404)
    expect((await ask('accounts-models')).status).toBe(400)
    expect(await ask('accounts-models', { account: 'acc_out' })).toEqual({ status: 409, body: { error: 'the agent of this account did not say its models' } })
  })
})

describe('every read of the phone’s table', () => {
  it('is asked here', () => {
    expect(Object.keys(READS).sort()).toEqual(reads.map(([cmd]) => cmd).sort())
  })
  it.each(reads.map(([cmd]) => cmd))('%s answers of the project it was given, and holds nothing of another', async (cmd) => {
    const args = READS[cmd]?.(MINE) ?? wholly(cmd)
    const r = await ask(cmd, args)
    expect([cmd, r.status, JSON.stringify(r.body).slice(0, 300)]).toEqual([cmd, 200, expect.any(String)])
    expect(JSON.stringify(r.body)).not.toContain(SECRET)
  })
  it.each(reads.filter(([cmd]) => READS[cmd]).map(([cmd]) => cmd))('%s says of another project’s what it says of nothing', async (cmd) => {
    const args = READS[cmd]!(THEIRS)
    const nothing = Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === 'string' && v.includes(SECRET) ? 'none_such' : v]))
    const theirs = await ask(cmd, args)
    const none = await ask(cmd, nothing)
    expect(theirs.status).toBe(404)
    expect(none.status).toBe(404)
    expect(without(theirs.body, args)).toBe(without(none.body, nothing))
    expect(without(theirs.body, args)).not.toContain(SECRET)
  })
  it.each(reads.filter(([, c]) => !c.content).map(([cmd]) => cmd))('%s with names and states only holds no text', async (cmd) => {
    const r = await ask(cmd, READS[cmd]?.(MINE) ?? wholly(cmd), names)
    expect(r.status).toBe(200)
    expect(JSON.stringify(r.body)).not.toContain(CONTENT)
    expect(JSON.stringify(r.body)).not.toContain(SECRET)
  })
  it.each(reads.map(([cmd]) => cmd))('%s takes no request id: it changes nothing', async (cmd) => {
    const r = await ask(cmd, READS[cmd]?.(MINE) ?? wholly(cmd), all, { request: 'r-9' })
    // `requests-show` reads a receipt, so it may be asked under an id as anybody may
    expect(r.status).toBe(cmd === 'requests-show' ? 200 : 400)
  })
})

describe('what happened to its Jobs and sessions', () => {
  const list = async (args: Record<string, unknown> = {}, grant = all): Promise<Record<string, any>[]> => ((await ask('activity-list', args, grant)).body as { rows: Record<string, any>[] }).rows
  const add = (...drafts: Parameters<EventRing['append']>[0]): void => void ring.append(drafts, LATER)
  it('is one row for each, the newest first, as the lists have them', async () => {
    add(
      { type: 'session.turn_ended', projectId: MINE.project, sessionId: 'term_plain_a', payload: { session: { id: 'term_plain_a' } } },
      { type: 'session.input_needed', sessionId: MINE.worker, projectId: MINE.project, payload: { session: { id: MINE.worker }, prompt: 'permission' } }
    )
    const rows = await list()
    expect(rows.map((r) => [r.id, r.at, r.what, r.stands])).toEqual([
      ['ev_0123456789ab_6', LATER, 'asks', 'open'],
      ['ev_0123456789ab_5', LATER, 'replied', 'open']
    ])
    expect(rows[0].job).toEqual(((await ask('jobs-list')).body as unknown[])[0])
    expect(rows[1].session).toEqual(((await ask('sessions-list')).body as { id: string }[]).find((s) => s.id === 'term_plain_a'))
    expect(await list({ limit: 1 })).toEqual(rows.slice(0, 1))
  })
  it('has nothing of another project, and no text for a phone of names only', async () => {
    add(
      { type: 'run.failed', projectId: THEIRS.project, jobId: THEIRS.job, runId: THEIRS.run, payload: { id: THEIRS.run } },
      { type: 'session.input_needed', projectId: THEIRS.project, sessionId: THEIRS.worker, payload: { session: { id: THEIRS.worker }, prompt: 'permission' } },
      { type: 'question.created', projectId: MINE.project, jobId: MINE.job, runId: MINE.run, taskId: MINE.task, payload: { id: MINE.question, question: `${CONTENT} asks` } }
    )
    expect((await list()).map((r) => r.job?.id)).toEqual([MINE.job])
    expect(JSON.stringify(await list())).not.toContain(SECRET)
    expect(JSON.stringify(await list({}, names))).not.toContain(CONTENT)
    expect(await list({}, names)).toMatchObject([{ what: 'asks', stands: 'open', job: { id: MINE.job } }])
  })
  it('is of 1 to 100', async () => {
    for (const limit of [0, 101, 1.5, '5']) expect((await ask('activity-list', { limit })).status).toBe(400)
    expect((await ask('activity-list', { limit: 100 })).status).toBe(200)
  })
})

describe('what a phone’s reads say', () => {
  const ids = (r: { body: unknown }): string[] => (r.body as { id: string }[]).map((x) => x.id).sort()
  it('lists only its projects’ records when it names none', async () => {
    expect(ids(await ask('projects-list'))).toEqual([MINE.project])
    expect(ids(await ask('jobs-list'))).toEqual([MINE.job])
    expect(ids(await ask('runs-list'))).toEqual([MINE.run])
    expect(ids(await ask('tasks-list'))).toEqual([MINE.task])
    expect(ids(await ask('questions-list'))).toEqual([MINE.question])
  })
  // An agent that works on a Task asks for a permission with a message of its own, which `questions-answer` takes too
  const at = (over: Record<string, unknown>): Promise<void> => {
    const state = phoneTestState(roots)
    for (const side of [MINE, THEIRS]) {
      const d = state.dispatches.find((x) => x.id === side.dispatch)!
      Object.assign(d, { externalAgent: { id: 'ext_1', name: 'My Copilot' }, outcome: undefined, endedAt: undefined })
      Object.assign(state.messages.find((m) => m.dispatchId === d.id)!, { answered: false, ...over })
    }
    return fs.writeFile(path.join(dir, 'orchestration.json'), JSON.stringify(state))
  }
  it('says of such a permission what is asked for, without the sentence it is asked with', async () => {
    await at({ body: permissionText('es', 'My Copilot', { title: 'npm test', kind: 'execute' }), options: ['Allow once', 'Reject'] })
    expect((await ask('questions-get', { id: `msg_${MINE.run}` })).body).toMatchObject({ question: 'npm test' })
    expect(((await ask('jobs-list')).body as Record<string, unknown>[])[0]).toMatchObject({ ask: 'npm test' })
  })
  it('lists the permission an agent asks for on a Task among the questions, while it waits', async () => {
    await at({ options: ['Allow once', 'Reject'] })
    const id = `msg_${MINE.run}`
    const list = (await ask('questions-list', { status: 'open' })).body as Record<string, unknown>[]
    expect(list.map((q) => q.id).sort()).toEqual([id, MINE.question].sort())
    expect(list.find((q) => q.id === id)).toEqual({ id, runId: MINE.run, taskId: MINE.task, question: `${CONTENT} body`, options: ['Allow once', 'Reject'], status: 'open', createdAt: expect.any(String) })
    expect((await ask('questions-get', { id })).body).toMatchObject({ id, question: `${CONTENT} body` })
    expect((await ask('questions-get', { id: `msg_${THEIRS.run}` })).status).toBe(404)
    // By names only: that it asks, not what
    expect(((await ask('questions-get', { id }, names)).body as { question: string }).question).toBe('')
    expect(((await ask('jobs-list')).body as Record<string, unknown>[])[0]).toMatchObject({ needs: 'permission', asks: { question: id } })
  })
  it('lists the sessions of its projects, each with the project it is in, and none that is in no project', async () => {
    const r = await ask('sessions-list')
    expect(ids(r)).toEqual([MINE.coordinator, 'term_plain_a', 'term_tree_a', MINE.worker].sort())
    expect((r.body as { projectId: string }[]).every((s) => s.projectId === MINE.project)).toBe(true)
    expect(JSON.stringify(r.body)).not.toContain('pty_')
    expect(ids(await ask('sessions-list', { status: 'ended' }))).toEqual([])
  })
  it('sees both projects when it was given both, each session in its own', async () => {
    const both = { ...all, projects: [MINE.project, NESTED.project] }
    expect(ids(await ask('jobs-list', {}, both))).toEqual([MINE.job, NESTED.job].sort())
    expect(ids(await ask('sessions-list', { project: NESTED.project }, both))).toEqual([`term_nested_${SECRET}`])
    expect(ids(await ask('sessions-list', { project: MINE.project }, both))).not.toContain(`term_nested_${SECRET}`)
  })
  it('says in its lists what each Job and session is at', async () => {
    const [job] = (await ask('jobs-list')).body as Record<string, unknown>[]
    expect(job).toMatchObject({ id: MINE.job, agent: 'claude', now: 'NAME-A task', needs: 'permission', asks: { session: MINE.worker }, runId: MINE.run, askedAt: NOW, checks: { passed: 0, total: 1 }, startedAt: NOW })
    const last = (r: { body: unknown }): unknown[] => (r.body as Record<string, unknown>[]).map((s) => [s.id, s.last, s.lastAt])
    expect(last(await ask('sessions-list'))).toEqual([
      [MINE.worker, `${CONTENT} last`, NOW],
      [MINE.coordinator, `${CONTENT} last`, NOW],
      ['term_plain_a', undefined, undefined],
      ['term_tree_a', `${CONTENT} last`, NOW]
    ])
    // Only the sessions it lists are read, and a phone of names is told when, not what
    expect(glanced.join()).not.toContain(SECRET)
    expect(last(await ask('sessions-list', {}, names))[0]).toEqual([MINE.worker, undefined, NOW])
  })
  it('says of a finished Job, and of its Task, that the code changed after its checks, once that was read', async () => {
    const state = phoneTestState(roots)
    for (const side of [MINE, THEIRS]) {
      Object.assign(state.runs.find((r) => r.id === side.run)!, { endedAt: NOW, worktree: `E:/wt/${side.run}` })
      Object.assign(state.tasks.find((t) => t.id === side.task)!, { status: 'completed', checked: { head: 'aaa', clean: true } })
      Object.assign(state.dispatches.find((d) => d.id === side.dispatch)!, { cwd: `E:/wt/${side.run}`, outcome: 'succeeded', endedAt: NOW })
    }
    await fs.writeFile(path.join(dir, 'orchestration.json'), JSON.stringify(state))
    const [first] = (await ask('jobs-list')).body as Record<string, unknown>[]
    expect(first).not.toHaveProperty('stale')
    for (const grant of [all, names]) {
      expect(((await ask('jobs-list', {}, grant)).body as Record<string, unknown>[])[0]).toMatchObject({ id: MINE.job, stale: true })
      expect((await ask('jobs-get', { id: MINE.job }, grant)).body).toMatchObject({ stale: true, tasks: [{ id: MINE.task, stale: true }] })
    }
    // One look for all of them, and none at another project's
    expect(looked).toEqual([`E:/wt/${MINE.run}`])
  })
  it('says in its list what a session waits for, that it works, and that a usage limit stops it, by names too', async () => {
    for (const grant of [all, names]) {
      const list = (await ask('sessions-list', {}, grant)).body as Record<string, unknown>[]
      expect(list.map((s) => [s.id, s.state, s.needs, s.askedAt, s.limit])).toEqual([
        [MINE.worker, 'waiting', 'permission', NOW, undefined],
        [MINE.coordinator, 'waiting', undefined, undefined, undefined],
        ['term_plain_a', 'working', undefined, undefined, undefined],
        ['term_tree_a', 'waiting', undefined, undefined, { resetsAt: LATER }]
      ])
    }
  })
  it('says which mark an agent has that was given a name of its own', async () => {
    const at = sessions.findIndex((s) => s.id === 'term_plain_a')
    sessions[at] = { ...sessions[at], agent: { id: 'ext_0000a9a9', instanceId: 'i', name: 'My Copilot', adapter: 'pty' } }
    const list = (await ask('sessions-list')).body as Record<string, unknown>[]
    expect(list.find((s) => s.id === 'term_plain_a')!.agent).toEqual({ id: 'ext_0000a9a9', name: 'My Copilot', mark: 'copilot' })
  })
  it('says what each Task of one Job is at, and to a phone of names only without a text', async () => {
    const tasks = async (grant?: PhoneGrant) => ((await ask('jobs-get', { id: MINE.job }, grant)).body as { tasks: Record<string, unknown>[] }).tasks
    expect(await tasks()).toEqual([expect.objectContaining({ id: MINE.task, title: 'NAME-A task', agent: 'claude', working: true, sessionId: MINE.worker, needs: 'permission', checks: { passed: 0, total: 1 }, startedAt: NOW })])
    expect(JSON.stringify(await tasks(names))).not.toContain(CONTENT)
  })
  it('says of one Job what its row in the list says', async () => {
    for (const grant of [all, names]) {
      const { agent, now, needs, asks, runId, ask: words, askedAt, choices, checks, startedAt } = ((await ask('jobs-list', {}, grant)).body as Record<string, unknown>[])[0]
      expect((await ask('jobs-get', { id: MINE.job }, grant)).body).toMatchObject({ agent, now, needs, asks, runId, askedAt, checks, startedAt, ...(words ? { ask: words, choices } : {}) })
    }
  })
  it('says it of the Jobs of each project it was given', async () => {
    const r = await ask('jobs-list', {}, { ...all, projects: [MINE.project, NESTED.project] })
    expect((r.body as { id: string; checks?: unknown }[]).map((j) => [j.id, j.checks])).toEqual([[MINE.job, { passed: 0, total: 1 }], [NESTED.job, { passed: 0, total: 1 }]])
  })
  it('never asks a session of another project for its conversation', async () => {
    await ask('sessions-conversation', { id: THEIRS.worker })
    await ask('sessions-facts', { id: `term_homeless_${SECRET}` })
    expect(asked).toEqual([])
  })
  it('gives a session’s facts without how the Host reads them, and with names only without its card', async () => {
    const r = await ask('sessions-facts', { id: MINE.worker })
    expect(r.body).toMatchObject({ id: MINE.worker, status: 'waiting', prompt: 'permission', requests: [{ id: 'q1' }], proc: 'q1', asking: { tool: 'Bash' } })
    expect(r.body).not.toHaveProperty('sources')
    expect((await ask('sessions-facts', { id: MINE.worker }, names)).body).toEqual({ id: MINE.worker, alive: true, status: 'waiting', prompt: 'permission', usage: null, model: 'opus' })
  })
  it('gives the figures of the computer and nothing of what runs there', async () => {
    expect(Object.keys((await ask('runtime-overview')).body as object).sort()).toEqual(['at', 'cpu', 'disk', 'memory', 'platform', 'startedAt', 'version'])
  })
  it('hears what happened in its projects, as types, times and ids, and moves on past the rest', async () => {
    const r = await ask('events-poll')
    expect(r.body).toEqual({
      events: [
        { id: 'ev_0123456789ab_1', type: 'question.created', sequence: 1, occurredAt: NOW, projectId: MINE.project, jobId: MINE.job, runId: MINE.run, taskId: MINE.task },
        { id: 'ev_0123456789ab_2', type: 'session.input_needed', sequence: 2, occurredAt: NOW, projectId: MINE.project, sessionId: MINE.worker }
      ],
      cursor: 'ev_0123456789ab_4',
      gap: false
    })
    expect((await ask('events-poll', { after: 'ev_0123456789ab_2' })).body).toEqual({ events: [], cursor: 'ev_0123456789ab_4', gap: false })
  })
  it('hears of a Job made while it waits', async () => {
    const waiting = ask('events-poll', { after: ring.tail(), waitMs: 5_000 })
    const made = await orch.call({ cmd: 'jobs-create', args: { objective: 'made meanwhile', cwd: roots.mine }, sessionId: '', from: { role: 'cli', toOthers: () => {} } as never })
    expect(made.status, JSON.stringify(made.body)).toBe(200)
    const id = (made.body as { id: string }).id
    ring.append([{ type: 'job.created', projectId: MINE.project, jobId: id, payload: {} }], NOW)
    expect((await waiting).body).toMatchObject({ events: [{ type: 'job.created', jobId: id }] })
  })
  it('reads the agents it may start by id and name, without where or how they run', async () => {
    expect((await ask('agents-list')).body).toEqual([{ id: 'ext_0000a9a9', agentId: 'github-copilot-cli', name: 'My Copilot', mark: 'copilot', state: 'ready' }])
  })
  it('keeps the check output for the one read that is for it', async () => {
    expect(JSON.stringify((await ask('tasks-check-output', { id: MINE.task })).body)).toContain(`${CONTENT} tail`)
    expect(JSON.stringify((await ask('runs-checks', { id: MINE.run })).body)).not.toContain(`${CONTENT} tail`)
    expect(JSON.stringify((await ask('runs-report', { id: MINE.run })).body)).toContain(`${CONTENT} report`)
    expect(JSON.stringify((await ask('jobs-get', { id: MINE.job })).body)).not.toContain(`${CONTENT} report`)
  })
  describe('what a Task came to', () => {
    type Result = { status: string; revision: number; taskStatus: string; report: { text: string } | null; project?: string; next: unknown; task: Record<string, unknown> & { checks?: Record<string, unknown>[] } }
    const result = async (args: Record<string, unknown> = {}): Promise<Result> => {
      const r = await ask('tasks-result', { id: MINE.task, ...args })
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      return r.body as Result
    }
    /** The Task as it stands: over, once, unless told otherwise. */
    const over = (task: Record<string, unknown> = {}, dispatch: Record<string, unknown> | null = {}): Promise<void> => {
      const state = phoneTestState(roots)
      Object.assign(state.tasks.find((t) => t.id === MINE.task)!, { status: 'completed', ...task })
      Object.assign(state.dispatches.find((d) => d.id === MINE.dispatch)!, { outcome: 'succeeded', endedAt: NOW, ...dispatch })
      if (dispatch === null) state.dispatches = state.dispatches.filter((d) => d.id !== MINE.dispatch)
      return fs.writeFile(path.join(dir, 'orchestration.json'), JSON.stringify(state))
    }
    it('comes with its row, its project and what may be done with it next', async () => {
      await over({ validateConfigIds: ['cfg'], recheckFailed: `${CONTENT} stopped` })
      expect(await result()).toMatchObject({
        status: 'succeeded',
        project: MINE.project,
        next: { ask: 'github', recheck: true },
        task: { id: MINE.task, title: 'NAME-A task', status: 'completed', reviewIssues: [{ title: `${CONTENT} issue`, file: `${CONTENT}.ts`, line: 1 }], recheckFailed: `${CONTENT} stopped` }
      })
      expect(Object.keys((await result()).task).sort()).toEqual(['agent', 'checks', 'endedAt', 'id', 'recheckFailed', 'reviewIssues', 'startedAt', 'status', 'title'])
    })
    it('says who did it and who reviewed it, by their names', async () => {
      await over()
      expect((await result()).task).toMatchObject({ agent: 'claude', startedAt: expect.any(String), endedAt: NOW })
      expect((await result()).task).not.toHaveProperty('reviewedBy')
    })
    it('names a reviewer by its registration’s agent', async () => {
      const state = phoneTestState(roots)
      Object.assign(state.tasks.find((t) => t.id === MINE.task)!, { status: 'completed' })
      const did = state.dispatches.find((d) => d.id === MINE.dispatch)!
      Object.assign(did, { outcome: 'succeeded', endedAt: NOW })
      state.dispatches.push({ ...did, id: 'dsp_review', review: true, externalReviewer: { id: 'ext_0000a9a9', name: 'My Copilot' } })
      await fs.writeFile(path.join(dir, 'orchestration.json'), JSON.stringify(state))
      expect((await result()).task).toMatchObject({ reviewedBy: { agent: 'My Copilot', mark: 'copilot' } })
    })
    it('says why a test failed, and of an output only how long it is', async () => {
      await over()
      const [check] = (await result()).task.checks!
      expect(check).toMatchObject({ status: 'failed', outputTailLength: `${CONTENT} tail`.length, diagnostics: [{ message: `${CONTENT} diagnostic`, detail: `${CONTENT} detail` }] })
      expect(JSON.stringify(await result())).not.toContain(`${CONTENT} tail`)
    })
    it('is under way while it is worked on', async () => {
      expect(await result()).toMatchObject({ status: 'running', taskStatus: 'dispatched', task: { status: 'dispatched' }, next: { ask: 'not-over', recheck: 'not-over' } })
    })
    it('is not there before it was begun, in the words of one that never was', async () => {
      await over({ status: 'ready' }, null)
      const r = await ask('tasks-result', { id: MINE.task })
      expect(r).toMatchObject({ status: 404, body: { code: 'NOT_FOUND' } })
      expect(without(r.body, { id: MINE.task })).toBe(without((await ask('tasks-result', { id: 'none' })).body, { id: 'none' }))
    })
    it('is what it last came to, once it was sent back and is not begun again', async () => {
      await over({ status: 'ready', revision: 2, checks: undefined })
      expect(await result()).toMatchObject({ revision: 1, report: { text: `${CONTENT} worker report` }, task: { status: 'ready', revision: 2 }, next: { ask: 'not-over' } })
      // Asked for by its number, it is that one's
      expect((await ask('tasks-result', { id: MINE.task, revision: 2 })).status).toBe(404)
    })
    it('the Task’s row and its result are of one state', async () => {
      const failed = { status: 'failed', checks: undefined }
      await over(failed)
      // Sent back by somebody at the computer while Git is read for the answer
      meanwhile = async () => {
        meanwhile = null
        const r = await orch.call({ cmd: 'tasks-revise', args: { task: MINE.task, instruction: 'again' }, sessionId: '', from: { role: 'app', toOthers: () => {} } })
        expect(r.status, JSON.stringify(r.body)).toBe(200)
      }
      expect(await result()).toMatchObject({ revision: 1, status: 'failed', taskStatus: 'failed', task: { status: 'failed' }, next: { ask: true } })
      expect(orch.state().tasks.find((t) => t.id === MINE.task)).toMatchObject({ status: 'ready', revision: 2 })
    })
  })
  // A phone names what it was shown; a name of another project's put beside one of its own finds nothing (AMC-38)
  it('finds no file and no attempt of another project’s run in its own', async () => {
    for (const [cmd, args] of [
      ['runs-diff', { id: MINE.run, file: `f_${SECRET}` }],
      ['runs-diff', { id: MINE.run, file: 'f1', dispatchId: THEIRS.dispatch }],
      ['runs-diff', { id: MINE.run, file: 'f1', taskId: THEIRS.task }],
      ['runs-changed-files', { id: MINE.run, dispatchId: THEIRS.dispatch }],
      ['runs-changed-files', { id: MINE.run, taskId: THEIRS.task }]
    ] as const) {
      const r = await ask(cmd, args)
      expect([cmd, r.status], JSON.stringify(args)).toEqual([cmd, 404])
      expect(without(r.body, args)).not.toContain(SECRET)
    }
  })
  it('reads pictures and videos, and no other file', async () => {
    for (const p of ['notes.ts', '.env', 'shot.png/../notes.ts', '../SECRET-B/clip.mp4']) {
      for (const cmd of ['files-chunk', 'files-image', 'media-probe']) {
        const r = await ask(cmd, { root: MINE.project, path: p, ...(cmd === 'files-chunk' ? { offset: 0, length: 100 } : {}) })
        expect([cmd, p, r.status >= 400], JSON.stringify(r.body)).toEqual([cmd, p, true])
        expect(JSON.stringify(r.body)).not.toContain(CONTENT)
      }
    }
  })
  // A project registered inside another's folder, and another repository's worktree there, are not that project
  it('reads no picture of another project that lies in its folder', async () => {
    const tree = path.join(roots.mine, 'trees', SECRET)
    const own = path.join(roots.mine, 'pictures')
    for (const at of [tree, own]) {
      await fs.mkdir(at, { recursive: true })
      for (const f of ['shot.png', 'clip.mp4']) await fs.writeFile(path.join(at, f), `${at === own ? CONTENT : SECRET} ${f}`)
    }
    const read = (cmd: string, p: string): Promise<{ status: number; body: unknown }> =>
      ask(cmd, { root: MINE.project, path: p, ...(cmd === 'files-chunk' ? { offset: 0, length: 100 } : {}) })
    for (const [cmd, file, none] of [['files-image', 'shot.png', 'none.png'], ['files-chunk', 'clip.mp4', 'none.mp4'], ['media-probe', 'clip.mp4', 'none.mp4']]) {
      expect((await read(cmd, `pictures/${file}`)).status, cmd).toBe(200)
      for (const at of [`${SECRET}-inner`, `trees/${SECRET}`]) {
        const r = await read(cmd, `${at}/${file}`)
        // The same words as for one that is not there
        const gone = JSON.stringify((await read(cmd, `${at}/${none}`)).body).replace(none, file)
        expect([cmd, r.status, r.body]).toEqual([cmd, 404, JSON.parse(gone)])
      }
    }
    // Given that one too, it is read by its own name
    const both = { ...all, projects: [MINE.project, NESTED.project] }
    expect((await ask('files-image', { root: NESTED.project, path: 'shot.png' }, both)).status).toBe(200)
  })
  it('is told a Task’s videos and images by their names in its folder, and no folder', async () => {
    const r = await ask('tasks-media', { id: MINE.task })
    const { files } = r.body as { files: { rel: string }[] }
    expect(files.map((f) => f.rel).sort()).toEqual(['clip.mp4', 'shot.png'])
    expect(JSON.stringify(r.body)).not.toContain(JSON.stringify(dir).slice(1, -1))
    for (const file of [`${SECRET}-inner/clip.mp4`, 'notes.ts', '.env', `../${SECRET}/clip.mp4`]) {
      const no = await ask('tasks-media-chunk', { id: MINE.task, file, offset: 0, length: 100 })
      expect([file, no.status >= 400], JSON.stringify(no.body)).toEqual([file, true])
    }
  })
  it('is told those of a Task another computer did, which are asked for by the key that is shown to nobody', async () => {
    const file = path.join(dir, 'orchestration.json')
    const s = phoneTestState(roots)
    const remote = { key: `plc_${SECRET}`, runtimeId: 'rt_b', computer: 'build-box', base: 'aaa', phase: 'placed' }
    await fs.writeFile(file, JSON.stringify({ ...s, dispatches: s.dispatches.map((d) => (d.taskId === MINE.task ? { ...d, remote } : d)) }))
    const r = await ask('tasks-media', { id: MINE.task })
    expect(r).toMatchObject({ status: 200, body: { total: 1, files: [{ rel: 'out/intro.mp4' }] } })
    expect((await ask('tasks-media-chunk', { id: MINE.task, file: 'out/intro.mp4', offset: 0, length: 9 })).status).toBe(200)
    expect(away).toEqual([[remote.key, 'placements-media', {}], [remote.key, 'placements-media-chunk', { file: 'out/intro.mp4', offset: 0, length: 9 }]])
    expect(JSON.stringify([r, await ask('tasks-get', { id: MINE.task })])).not.toContain(SECRET)
  })
  describe('a video or an image that a conversation names', () => {
    const tree = (): string => path.join(dir, 'trees', 'a')
    const media = (file: unknown, id = 'term_plain_a', grant = all): Promise<{ status: number; body: unknown }> => ask('sessions-media', { id, file }, grant)
    const text = async (file: string, id = 'term_plain_a'): Promise<string> => {
      const r = await ask('sessions-media-chunk', { id, file, offset: 0, length: 100 })
      return r.status === 200 ? Buffer.from((r.body as { base64: string }).base64, 'base64').toString() : (r.body as { code: string }).code
    }
    beforeEach(async () => {
      for (const [at, body] of [[path.join(tree(), 'out'), `${CONTENT} of the tree`], [path.join(roots.mine, 'trees', SECRET), SECRET]]) {
        await fs.mkdir(at, { recursive: true })
        await fs.writeFile(path.join(at, 'intro.mp4'), body)
      }
    })

    it('is found from the folder the session works in, and read by the name that is answered', async () => {
      const r = await media('intro.mp4', 'term_tree_a')
      expect(r).toMatchObject({ status: 200, body: { file: 'out/intro.mp4', rel: 'out/intro.mp4', kind: 'video', size: 21 } })
      expect(JSON.stringify(r.body)).not.toContain(JSON.stringify(dir).slice(1, -1))
      expect(await text('out/intro.mp4', 'term_tree_a')).toBe(`${CONTENT} of the tree`)
    })
    it('may be in another folder of its project', async () => {
      const r = await media(path.join(tree(), 'out', 'intro.mp4'))
      expect(r).toMatchObject({ status: 200, body: { rel: 'out/intro.mp4' } })
      expect(await text((r.body as { file: string }).file)).toBe(`${CONTENT} of the tree`)
    })
    it('is never one of another project, nor another kind of file', async () => {
      const words = (r: { body: unknown }, file: string): string => (r.body as { error: string }).error.replace(JSON.stringify(file), 'it')
      const gone = words(await media('none.mp4'), 'none.mp4')
      for (const file of ['intro.mp4', `trees/${SECRET}/intro.mp4`, `${SECRET}-inner/clip.mp4`, `../${SECRET}/clip.mp4`, path.join(roots.theirs, 'clip.mp4'), path.join(dir, 'none.mp4')]) {
        const r = await media(file)
        expect([file, r.status, words(r, file)]).toEqual([file, 404, gone])
        expect(await text(file), file).toBe('FILE_NOT_FOUND')
      }
      for (const file of ['notes.ts', '.env', undefined, '', 7, `${'a'.repeat(5_000)}.mp4`]) expect((await media(file)).status, String(file).slice(0, 20)).toBe(400)
      expect(await text('notes.ts')).toBe('NOT_MEDIA')
    })
  })
  it('of a project that is gone, nothing; of the state it never sees, nothing', async () => {
    expect(ids(await ask('jobs-list', {}, { ...all, projects: ['prj_gone'] }))).toEqual([])
    for (const cmd of ['state-get', 'files-read', 'runtime-logs']) expect((await ask(cmd)).status, cmd).toBe(403)
    // One that nobody decided about for phones is not there for them
    expect(await ask('agents-inspect')).toEqual({ status: 501, body: { error: 'this Host does not answer agents-inspect; update the Astera app' } })
  })
})
