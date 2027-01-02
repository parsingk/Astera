// What a paired phone may change (Mobile M1 design §8, §9), through this Host's own commands: every change of its table on a
// project it was given and on one it was not, and the rule a terminal session is answered by.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HostSession, SessionTurn } from '../core/orchestration/command'
import { PHONE_COMMANDS } from '../core/host/phoneGate'
import { MINE, NESTED, phoneTestState, SECRET, THEIRS, type Side } from '../core/host/phoneTestState'
import type { PhoneAction, PhoneGrant } from '../core/remote/phoneGrant'
import { removeFixture } from '../core/testFixtures'
import { tempDir } from '../core/worktrees/testRepo'
import { createHostOrch } from './orch'
import { createRemoteSessions } from './remoteSessions'

const NOW = '2026-12-29T00:00:00.000Z'
const all: PhoneGrant = { actions: ['reply', 'approve', 'control', 'start'], projects: [MINE.project], namesOnly: false }
const without = (a: PhoneAction): PhoneGrant => ({ ...all, actions: all.actions.filter((x) => x !== a) })
type Answer = { status: number; body: Record<string, unknown>; replayed?: true }

let dir: string
let roots: { mine: string; theirs: string }
let orch: ReturnType<typeof createHostOrch>
/** What reached a session, a process or the starter. */
let did: string[]
/** What a terminal session's turn answers, one look after another; the last one stays. */
let turns: Array<SessionTurn | null>
/** Its turn once the text was typed, before Enter. */
let typed: SessionTurn | null
let cards: Array<{ id: string; kind: 'approval'; about: { tool: string; lines: string[] }; decisions: string[] }>
let created: Array<Record<string, unknown>>
/** Whether a new session finds no folder to start in. */
let folderGone: boolean
let sessions: HostSession[]
/** Whether this Host runs the checks. */
let drives: boolean

const row = (id: string, cwd: string, over: Partial<HostSession> = {}): HostSession => ({ id, kind: 'terminal', title: 't', accountId: 'acc_1', cwd, alive: true, state: 'waiting', ptyId: `pty_${id}`, ...over }) as HostSession
const waiting: SessionTurn = { alive: true, state: 'waiting', prompt: null }

beforeEach(async () => {
  dir = await tempDir('astera-phone-changes-')
  roots = { mine: path.join(dir, 'a'), theirs: path.join(dir, SECRET) }
  for (const root of [roots.mine, roots.theirs]) await fs.mkdir(root, { recursive: true })
  const state = phoneTestState(roots)
  // A run going on: no revoked computer's pause on its job, and no worker open that only the app could end
  delete state.jobs.find((j) => j.id === MINE.job)!.pausedBy
  Object.assign(state.dispatches.find((d) => d.id === MINE.dispatch)!, { endedAt: NOW, workerState: 'exited' })
  // The question holds its task
  state.tasks.find((t) => t.id === MINE.task)!.status = 'blocked'
  await fs.writeFile(path.join(dir, 'orchestration.json'), JSON.stringify(state))
  sessions = [
    row(MINE.worker, roots.mine),
    row('chat_a', roots.mine, { kind: 'chat', state: 'unknown', ptyId: undefined } as never),
    row(THEIRS.worker, roots.theirs),
    row(NESTED.worker, path.join(roots.mine, `${SECRET}-inner`)),
    row(`chat_${SECRET}`, roots.theirs, { kind: 'chat', ptyId: undefined } as never)
  ]
  did = []
  drives = false
  created = []
  folderGone = false
  turns = [waiting]
  typed = waiting
  cards = []
  const turn = async (): Promise<SessionTurn | null> => (turns.length > 1 ? turns.shift()! : turns[0])
  const sessionById = async (id: string): Promise<HostSession | null> => sessions.find((s) => s.id === id) ?? null
  const chats = {
    has: () => true,
    isWriter: () => true,
    turnOf: () => null,
    chosenModelOf: () => null,
    subscribe: () => () => {},
    requests: () => cards,
    prompts: (id: string) => cards.map((c) => ({ id: c.id, sessionId: id, kind: c.kind, tool: 'Bash', summary: 'npm test' })),
    kill: (id: string) => void did.push(`kill ${id}`),
    interrupt: async (id: string) => (did.push(`stop ${id}`), { outcome: 'confirmed' }),
    pickModel: async (id: string, model: string, effort: string | null) => (did.push(`model ${id} ${model} ${effort}`), { model, effort, models: [] }),
    send: async (id: string, text: string) => void did.push(`chat ${id} ${text}`),
    answerCard: async (id: string, req: string, answer: { decision: string }) => {
      if (!cards.some((c) => c.id === req)) throw Object.assign(new Error('not open'), { reason: 'not-open' })
      cards = cards.filter((c) => c.id !== req)
      did.push(`answer ${id} ${req} ${answer.decision}`)
    }
  } as never
  orch = createHostOrch({
    profileDir: dir,
    version: '9.9.9',
    now: () => NOW,
    hostStartedAt: () => NOW,
    runningSessions: () => sessions.length,
    aliveSessionIds: () => new Set(sessions.map((s) => s.id)),
    act: async (name: string) => (did.push(`act ${name}`), {}),
    hasApp: () => false,
    onState: () => {},
    log: () => {},
    chats,
    drive: { owns: () => drives, checks: { lang: async () => 'en', recheck: async (a: { taskId: string }) => (did.push(`recheck ${a.taskId}`), { ok: true }) } } as never,
    createSession: async (o: Record<string, unknown>) => {
      if (folderGone) throw new Error(`CWD_MISSING: ${String(o.cwd)} does not exist`)
      return (created.push(o), did.push('create'), { id: 'term_new' }) as never
    },
    sessions: {
      listSessions: async () => sessions,
      sessionById,
      readSession: async () => ({ cols: 80, rows: 24, screen: [], scrollback: [] }),
      sendSession: async (id: string, text: string, enter: boolean, _by: unknown, guard?: (typed?: SessionTurn | null) => Promise<unknown>) => {
        const held = await guard?.()
        if (held) return held
        const left = await guard?.(typed)
        did.push(`type ${id} ${text}${enter && !left ? ' <enter>' : ''}`)
        return left ?? undefined
      },
      readChat: async () => [],
      sendChat: async () => {},
      serial: (_id: string, run: () => Promise<unknown>) => run(),
      sessionTurn: turn
    } as never,
    remoteSessions: createRemoteSessions({
      ptys: { kill: (id: string) => void did.push(`kill ${id}`) } as never,
      procs: { list: () => [] } as never,
      sessions: { listSessions: async () => sessions, sessionById, sessionTurn: turn } as never,
      holdersOf: () => [],
      hasApp: () => false,
      askApp: async () => ({}),
      statusLinePayload: async () => null,
      accounts: async () => [],
      chats
    })
  } as never)
  await fs.writeFile(path.join(dir, 'accounts.json'), JSON.stringify({ accounts: [{ id: 'acc_1', label: 'Work', configDir: dir, color: '#fff', createdAt: NOW, provider: 'claude' }] }))
})
afterEach(() => removeFixture(dir))

const from = (grant: PhoneGrant, id = 'ph_1') => ({ role: 'controller' as const, principal: { clientId: id, name: 'phone', permission: 'read-only' as const, kind: 'person' as const, phone: grant }, toOthers: () => {} })
const ask = async (cmd: string, args: Record<string, unknown>, grant = all, over: { request?: string; retry?: true; phone?: string } = {}): Promise<Answer> => {
  const { phone, ...rest } = over
  return (await orch.call({ cmd, args, sessionId: '', from: from(grant, phone), ...rest } as never)) as Answer
}
const code = (r: Answer): unknown => r.body.code
const stateNow = (): string => JSON.stringify(orch.state())

const allow = { kind: 'approval', decision: 'accept' }
const card = { id: 'q1', kind: 'approval' as const, about: { tool: 'Bash', lines: ['npm test'] }, decisions: ['accept', 'decline'] }
const CHANGES: Record<string, (s: Side) => Record<string, unknown>> = {
  'sessions-send': (s) => ({ id: s.worker, text: 'go on' }),
  'sessions-answer': (s) => ({ id: s === MINE ? 'chat_a' : `chat_${SECRET}`, request: 'q1', answer: allow }),
  'questions-answer': (s) => ({ id: s.question, answer: 'yes' }),
  'runs-stop': (s) => ({ id: s.run }),
  'runs-resume': (s) => ({ id: s.run }),
  'sessions-cancel': (s) => ({ id: s === MINE ? 'chat_a' : `chat_${SECRET}` }),
  'sessions-model': (s) => ({ id: s === MINE ? 'chat_a' : `chat_${SECRET}`, model: 'opus', effort: 'low' }),
  'sessions-stop': (s) => ({ id: s.worker }),
  'sessions-create': (s) => ({ project: s.project, account: 'acc_1', prompt: 'hello' }),
  'tasks-revise': (s) => ({ task: s.task, instruction: 'the empty case too' }),
  'tasks-recheck': (s) => ({ task: s.task }),
  'jobs-run': (s) => ({ id: s.job })
}
const names = Object.keys(CHANGES)

describe('every change of the phone’s table', () => {
  it('is asked here', () => {
    expect(names.sort()).toEqual(Object.entries(PHONE_COMMANDS).filter(([, c]) => c.action !== 'see' && c.action !== 'leave').map(([cmd]) => cmd).sort())
  })
  it.each(names)('%s on another project’s answers as one that is not there, and does nothing', async (cmd) => {
    cards = [card]
    await ask('jobs-list', {})
    const before = stateNow()
    for (const s of [THEIRS, NESTED]) {
      const args = CHANGES[cmd](s)
      const r = await ask(cmd, args, all, { request: `r-${s.job}` })
      expect([r.status, code(r)], JSON.stringify(r.body)).toEqual([404, 'NOT_FOUND'])
      // The same words as for one that never was
      const by = ['id', 'task', 'project'].find((k) => k in args)!
      const gone = await ask(cmd, { ...args, [by]: 'nothing' })
      const asked = String(args[by])
      expect(JSON.stringify(r.body).replaceAll(asked, '*')).toBe(JSON.stringify(gone.body).replaceAll('nothing', '*'))
    }
    expect(did).toEqual([])
    expect(stateNow()).toBe(before)
  })
  it.each(names)('%s is refused without its action, before anything is looked at', async (cmd) => {
    const r = await ask(cmd, CHANGES[cmd](MINE), without(PHONE_COMMANDS[cmd].action as PhoneAction))
    expect([r.status, code(r)]).toEqual([403, 'PHONE_NOT_ALLOWED'])
    expect(did).toEqual([])
  })
  it.each(names.filter((n) => n !== 'runs-resume' && n !== 'jobs-run' && n !== 'tasks-recheck'))('%s acts on a project it was given', async (cmd) => {
    cards = [card]
    const r = await ask(cmd, CHANGES[cmd](MINE))
    expect(r.status, JSON.stringify(r.body)).toBe(200)
  })
  it('answers the permission an agent asks for on a Task, in its own projects', async () => {
    const state = phoneTestState(roots)
    for (const side of [MINE, THEIRS]) {
      Object.assign(state.dispatches.find((d) => d.id === side.dispatch)!, { externalAgent: { id: 'ext_1', name: 'My Copilot' }, outcome: undefined, endedAt: undefined })
      Object.assign(state.messages.find((m) => m.dispatchId === side.dispatch)!, { answered: false, options: ['Allow once', 'Reject'] })
    }
    await fs.writeFile(path.join(dir, 'orchestration.json'), JSON.stringify(state))
    expect((await ask('questions-answer', { id: `msg_${THEIRS.run}`, answer: 'Reject' })).status).toBe(404)
    expect((await ask('questions-answer', { id: `msg_${MINE.run}`, answer: 'Reject' }, without('approve'))).status).toBe(403)
    expect(await ask('questions-answer', { id: `msg_${MINE.run}`, answer: 'Allow once' })).toMatchObject({ status: 200, body: { resolution: 'Allow once' } })
    expect(orch.state().messages.find((m) => m.id === `msg_${MINE.run}`)).toMatchObject({ answered: true, answerBody: 'Allow once' })
  })
  it('stops a run and goes on with it', async () => {
    expect((await ask('runs-stop', { id: MINE.run })).status).toBe(200)
    const stopped = stateNow()
    expect((await ask('runs-resume', { id: MINE.run })).status).toBe(200)
    expect(stateNow()).not.toBe(stopped)
  })
  // The command's own answer is the whole record: its folder, its Git, what GitHub said of it
  it('answers a change with the record as this phone reads it', async () => {
    const names = { ...all, namesOnly: true }
    for (const grant of [all, names]) {
      const run = await ask('runs-resume', { id: MINE.run }, grant)
      expect(run.body).toEqual((await ask('runs-get', { id: MINE.run }, grant)).body)
      if (grant === names) for (const key of ['git', 'githubState']) expect(run.body, key).not.toHaveProperty(key)
    }
  })
  it('sends a Task back to its agent with the words typed, and is told no more than which revision it is on', async () => {
    const r = await ask('tasks-revise', { task: MINE.task, instruction: 'the empty case too' }, all, { request: 'r-more' })
    expect(r).toMatchObject({ status: 200, body: { taskId: MINE.task, revision: 2 } })
    expect(Object.keys(r.body).sort()).toEqual(['revision', 'taskId'])
    expect(orch.state().tasks.find((t) => t.id === MINE.task)).toMatchObject({ status: 'ready', revision: 2, revisionRequests: [{ revision: 2, instruction: 'the empty case too', by: 'person' }] })
    // Sent twice, asked once
    expect(await ask('tasks-revise', { task: MINE.task, instruction: 'the empty case too' }, all, { request: 'r-more', retry: true })).toMatchObject({ body: { revision: 2 }, replayed: true })
    expect(await ask('tasks-revise', { task: MINE.task, instruction: 'and more' })).toMatchObject({ status: 409, body: { reason: 'not-over' } })
  })
  it('is told why the checks of a Task are not run again now', async () => {
    expect(await ask('tasks-recheck', { task: MINE.task })).toMatchObject({ status: 409, body: { reason: 'not-over' } })
  })
  it('has the checks of a finished Task run again', async () => {
    const state = phoneTestState(roots)
    Object.assign(state.tasks.find((t) => t.id === MINE.task)!, { status: 'completed', validateConfigIds: ['cfg'] })
    Object.assign(state.dispatches.find((d) => d.id === MINE.dispatch)!, { endedAt: NOW, outcome: 'succeeded' })
    await fs.writeFile(path.join(dir, 'orchestration.json'), JSON.stringify(state))
    drives = true
    expect(await ask('tasks-recheck', { task: MINE.task })).toEqual({ status: 200, body: { taskId: MINE.task, checks: 1 } })
    expect(did).toEqual([`recheck ${MINE.task}`])
  })
  it('reaches a job to run it: this one has a run going', async () => {
    const r = await ask('jobs-run', { id: MINE.job })
    expect([r.status, r.body.error]).toEqual([409, expect.stringContaining('running')])
  })
  it('picks the model of a chat, not of a terminal, nor how much an agent asks', async () => {
    expect(await ask('sessions-model', { id: 'chat_a', model: 'opus', effort: 'low' })).toMatchObject({ status: 200, body: { model: 'opus', effort: 'low' } })
    expect(did).toEqual(['model chat_a opus low'])
    expect((await ask('sessions-model', { id: MINE.worker, model: 'opus' })).status).toBe(400)
    expect(await ask('sessions-option', { id: 'chat_a', config: 'mode', value: 'yolo' })).toMatchObject({ status: 403, body: { code: 'PHONE_NOT_ALLOWED' } })
  })
  it('stops the turn of a chat, not of a terminal', async () => {
    expect(await ask('sessions-cancel', { id: 'chat_a' })).toMatchObject({ status: 200, body: { outcome: 'confirmed' } })
    expect(did).toEqual(['stop chat_a'])
    expect((await ask('sessions-cancel', { id: MINE.worker })).status).toBe(400)
  })
})

describe('a message to a terminal session', () => {
  const send = (over: Record<string, unknown> = {}, grant = all): Promise<Answer> => ask('sessions-send', { id: MINE.worker, text: 'go on', ...over }, grant)
  it('is typed once, with Enter, when it waits for its next one', async () => {
    expect(await send()).toMatchObject({ status: 200, body: { sent: true } })
    expect(did).toEqual([`type ${MINE.worker} go on <enter>`])
  })
  it.each([
    ['working', { alive: true, state: 'working', prompt: null }],
    ['prompt', { alive: true, state: 'waiting', prompt: 'permission' }],
    ['prompt', { alive: true, state: 'waiting', prompt: 'question' }],
    ['unknown', { alive: true, state: 'unknown', prompt: null }],
    ['unknown', { alive: false, state: 'unknown', prompt: null }],
    ['unknown', null]
  ] as Array<[string, SessionTurn | null]>)('is refused as %s when its turn is %j', async (reason, turn) => {
    turns = [turn]
    const r = await send()
    expect([r.status, code(r), r.body.reason]).toEqual([409, 'SESSION_NOT_WAITING', reason])
    expect(did).toEqual([])
  })
  // Review Focus 4
  it('is not typed into a prompt that opened after the first look, and leaves no receipt', async () => {
    turns = [waiting, { alive: true, state: 'waiting', prompt: 'permission' }]
    const r = await ask('sessions-send', { id: MINE.worker, text: 'go on' }, all, { request: 'r-1' })
    expect([r.status, code(r), r.body.reason]).toEqual([409, 'SESSION_NOT_WAITING', 'prompt'])
    expect(did).toEqual([])
    turns = [waiting]
    const again = await ask('sessions-send', { id: MINE.worker, text: 'go on' }, all, { request: 'r-1' })
    expect([again.status, again.replayed]).toEqual([200, undefined])
  })
  it.each([
    ['prompt', { alive: true, state: 'waiting', prompt: 'permission' }],
    ['working', { alive: true, state: 'working', prompt: null }],
    ['unknown', { alive: false, state: 'unknown', prompt: null }]
  ] as Array<[string, SessionTurn]>)('says that its text was left without Enter when the session came to be %s meanwhile, and is not typed twice', async (reason, turn) => {
    typed = turn
    const go = (): Promise<Answer> => ask('sessions-send', { id: MINE.worker, text: 'go on' }, all, { request: 'r-2' })
    const r = await go()
    expect([r.status, code(r), r.body.reason]).toEqual([409, 'SESSION_TEXT_LEFT', reason])
    expect(await go()).toMatchObject({ status: 409, replayed: true, body: { code: 'SESSION_TEXT_LEFT' } })
    expect(did).toEqual([`type ${MINE.worker} go on`])
  })
  // Typed as keys: Shift+Tab turns the permission checks off, and an Enter in the middle is an answer to whatever opens next
  it.each(['\u001b[Z', 'go\u0003', 'yes\r1', 'x\u007f', 'x\u009b1m'])('is refused when it holds a key and not a text: %j', async (text) => {
    const r = await send({ text })
    expect([r.status, code(r)]).toEqual([400, 'INVALID_ARGUMENT'])
    expect(did).toEqual([])
  })
  it('may have lines', async () => {
    expect((await send({ text: 'one\r\ntwo\n\tthree' })).status).toBe(200)
    expect(did).toEqual([`type ${MINE.worker} one\ntwo\n\tthree <enter>`])
  })
  // `!` in an agent's terminal runs a command here at once, asked by nobody, and `/` is a command of the agent's own
  // (`/logout`, `/permissions`): what `approve` is for
  it('runs no command of this computer without the action to allow one', async () => {
    for (const text of ['!rm -rf x', '  ! ls', '/logout', '\n/exit']) {
      const r = await send({ text }, without('approve'))
      expect([r.status, code(r)]).toEqual([403, 'PHONE_NOT_ALLOWED'])
    }
    expect(did).toEqual([])
    expect((await send({ text: '!ls' })).status).toBe(200)
  })
  it('a computer paired beside it is held to none of this', async () => {
    turns = [{ alive: true, state: 'working', prompt: null }]
    const principal = { clientId: 'cli_1', name: 'laptop', permission: 'full-control', kind: 'person' }
    const r = await orch.call({ cmd: 'sessions-send', args: { id: MINE.worker, text: 'go' }, sessionId: '', from: { role: 'controller', principal, toOthers: () => {} } } as never)
    expect(r.status).toBe(200)
  })
})

describe('a chat session', () => {
  it('takes a message, and refuses one while a card is open', async () => {
    expect((await ask('sessions-send', { id: 'chat_a', text: '!important' }, without('approve'))).status).toBe(200)
    expect(did).toEqual(['chat chat_a !important'])
    cards = [card]
    expect((await ask('sessions-send', { id: 'chat_a', text: 'go' })).status).toBe(409)
    expect(did).toHaveLength(1)
  })
  it('gives one card to one of two phones', async () => {
    cards = [card]
    const args = { id: 'chat_a', request: 'q1', answer: allow }
    const two = await Promise.all([ask('sessions-answer', args), ask('sessions-answer', args, all, { phone: 'ph_2' })])
    expect(two.map((r) => r.status).sort()).toEqual([200, 409])
    expect(did).toEqual(['answer chat_a q1 accept'])
  })
})

describe('a call sent again', () => {
  const args = { id: MINE.worker, text: 'go on' }
  it('is answered from its receipt for the same phone, and is unknown to another', async () => {
    const first = await ask('sessions-send', args, all, { request: 'r-1' })
    expect(await ask('sessions-send', args, all, { request: 'r-1', retry: true })).toEqual({ ...first, replayed: true })
    const other = await ask('sessions-send', args, all, { request: 'r-1', retry: true, phone: 'ph_2' })
    expect(other.status).not.toBe(200)
    expect(did).toHaveLength(1)
  })
  // A session that was stopped is soon not listed: its answer is still the phone's
  it('is answered though its target is gone since', async () => {
    const first = await ask('sessions-stop', { id: MINE.worker }, all, { request: 'r-2' })
    sessions = sessions.filter((s) => s.id !== MINE.worker)
    expect(await ask('sessions-stop', { id: MINE.worker }, all, { request: 'r-2', retry: true })).toEqual({ ...first, replayed: true })
  })
  // Review Focus 3
  it('is not answered from what the phone did before its grant was changed', async () => {
    await ask('sessions-send', args, all, { request: 'r-3' })
    for (const grant of [without('start'), { ...all, projects: [MINE.project, 'prj_more'] }]) {
      const r = await ask('sessions-send', args, grant, { request: 'r-3', retry: true })
      expect(r.replayed).toBeUndefined()
      expect(r.status).not.toBe(200)
      expect((await ask('requests-show', { id: 'r-3' }, grant)).body).not.toMatchObject({ state: 'completed' })
    }
    expect(did).toHaveLength(1)
  })
})

describe('a session a phone starts', () => {
  const start = { project: MINE.project, account: 'acc_1', prompt: 'line one\n"line" two' }
  // A chat is the kind it can answer: a terminal's permission prompt is drawn on a screen it does not see
  it('is a chat in the project’s folder, a person’s', async () => {
    expect(await ask('sessions-create', { ...start, title: 'From the phone' })).toMatchObject({ status: 200, body: { id: 'term_new' } })
    expect(created).toEqual([{ kind: 'chat', accountId: 'acc_1', cwd: roots.mine, title: 'From the phone', prompt: start.prompt, rollAccountIds: [], unattended: 'hold' }])
  })
  it('is told where the folder of the project is gone', async () => {
    folderGone = true
    const r = await ask('sessions-create', start)
    expect([r.status, code(r)]).toEqual([400, 'CWD_MISSING'])
  })
  it('starts on the model it names', async () => {
    await ask('sessions-create', { ...start, model: 'opus', effort: 'low' })
    expect(created).toMatchObject([{ kind: 'chat', model: 'opus', effort: 'low' }])
  })
  it.each(['cwd', 'bypassPermissions', 'sandbox', 'kind', 'agentProfile', 'unattended', 'rollAccounts', 'modelProfile'])('takes no %s', async (key) => {
    const r = await ask('sessions-create', { ...start, [key]: true })
    expect([r.status, code(r)]).toEqual([400, 'INVALID_ARGUMENT'])
    expect(created).toEqual([])
  })
})
