// ACP agent sessions through the sessions and chats commands (S5 Task 9): `sessions create --agent` starts one on the
// Host's ACP session manager, and `sessions list/read/send` and `chats pending/answer` reach it by its `acp_` id, gated
// as a chat session is. An agent caller reaches only the ACP sessions it created (ADR-UA-11). The manager is a stub here
// (the port is command.ts's AcpSessionsPort); its own behaviour is host/acpSessions.test.ts's.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ACP_IMAGE_MAX_BYTES } from '../acp/attachmentLimits'
import { handleCommand, type AcpSessionsPort, type ChatTurnState, type HostSession, type OrchServerDeps } from './command'
import { emptyState, type OrchState } from './state'
import type { ChatPrompt, ChatTurn } from '../sessions/chatRead'

const NOW = '2026-12-10T00:00:00.000Z'
const ACP = 'acp_0123456789ab'
const THEIRS = 'acp_ba9876543210'
const PERSONS = 'acp_00000000aaaa'

const acpRow = (over: Partial<HostSession> = {}): HostSession => ({
  id: ACP,
  kind: 'chat',
  title: 'gem',
  accountId: null,
  cwd: 'D:/p',
  alive: true,
  state: 'waiting',
  agent: { id: 'gemini', instanceId: 'ext_0000abcd', name: 'Gemini', adapter: 'acp' },
  lifecycle: 'ready',
  ...over
})
const claudeRow: HostSession = { id: 'sess_c', kind: 'terminal', title: 't', accountId: 'acc_c', cwd: 'D:/p', alive: true, state: 'waiting' }

type Gate = NonNullable<OrchServerDeps['acpSessions']>['gate']

const stubAcp = (o: {
  rows?: HostSession[]
  createdBy?: Record<string, string>
  create?: AcpSessionsPort['create']
  send?: AcpSessionsPort['send']
  turns?: Array<ChatTurnState | undefined>
  prompts?: ChatPrompt[]
  answer?: Gate['answer']
  prompt?: { image: boolean; embeddedContext: boolean } | null
} = {}) => {
  const rows = o.rows ?? [acpRow()]
  const turns = [...(o.turns ?? [])]
  const replies: ChatTurn[] = [{ role: 'assistant', text: 'the tests pass', tools: [] }]
  const port = {
    rows: vi.fn(() => rows),
    has: vi.fn((id: string) => rows.some((r) => r.id === id)),
    record: vi.fn((id: string) => (rows.some((r) => r.id === id) ? { ...(o.createdBy?.[id] !== undefined ? { createdBy: o.createdBy[id] } : {}) } : undefined)),
    create: vi.fn(o.create ?? (async () => acpRow())),
    send: vi.fn(o.send ?? (async () => ({ sent: true as const }))),
    promptCapabilities: vi.fn((): { image: boolean; embeddedContext: boolean } | null | undefined => (o.prompt === undefined ? { image: true, embeddedContext: false } : o.prompt)),
    turnOf: vi.fn((): ChatTurnState | undefined => (turns.length > 1 ? turns.shift() : turns[0])),
    chatTurns: vi.fn(async () => replies),
    gate: {
      prompts: vi.fn((sid?: string) => (o.prompts ?? []).filter((p) => sid === undefined || p.sessionId === sid)),
      open: vi.fn(() => []),
      answer: vi.fn(o.answer ?? (() => ({ answered: true as const })))
    }
  }
  return port
}

const makeDeps = (acp: ReturnType<typeof stubAcp>, extra: Partial<OrchServerDeps> = {}, state?: OrchState): OrchServerDeps => {
  const box = { state: state ?? emptyState() }
  return {
    getState: () => box.state,
    setState: async (next: OrchState) => {
      box.state = next
    },
    listAccounts: () => [{ id: 'acc_c', label: 'C', provider: 'claude' as const }],
    now: () => NOW,
    listSessions: async () => [claudeRow],
    readSession: async () => ({ cols: 80, rows: 24, screen: [], scrollback: [] }),
    sendSession: vi.fn(async () => {}),
    readChat: vi.fn(async () => []),
    chatSend: vi.fn(async () => ({ sent: true as const })),
    chatPending: vi.fn(async () => null),
    chatTurn: vi.fn(async () => undefined),
    chatPrompts: vi.fn(async () => ({ prompts: [], complete: true })),
    chatAnswer: vi.fn(async () => ({ answered: true as const })),
    createSession: vi.fn(async () => claudeRow),
    acpSessions: acp,
    ...extra
  } as unknown as OrchServerDeps
}

const shell = { sessionId: '', role: 'cli' as const }
const agent = { sessionId: 'sess_agent', role: 'cli' as const }
const error = (r: { body: unknown }): string => (r.body as { error: string }).error

describe('sessions create --agent', () => {
  it('sessions create --agent starts an ACP session and answers its row', async () => {
    const acp = stubAcp()
    const deps = makeDeps(acp)
    const r = await handleCommand(deps, shell, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p', title: 'gem', prompt: 'run the tests' })
    expect(r.status).toBe(200)
    const body = r.body as HostSession
    expect(body.agent?.instanceId).toBe('ext_0000abcd')
    expect(body.kind).toBe('chat')
    expect(body.accountId).toBeNull()
    // A person's shell: no creator, not started by an agent
    expect(acp.create).toHaveBeenCalledWith({ agentId: 'ext_0000abcd', cwd: 'D:/p', title: 'gem', prompt: 'run the tests' }, { callerBoxed: false })
    expect(deps.createSession).not.toHaveBeenCalled()
  })

  it('takes --unattended and --kind chat, and refuses an id that is no external agent', async () => {
    const acp = stubAcp()
    const deps = makeDeps(acp)
    expect((await handleCommand(deps, shell, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p', kind: 'chat', unattended: 'deny-after-60s' })).status).toBe(200)
    expect(acp.create).toHaveBeenLastCalledWith({ agentId: 'ext_0000abcd', cwd: 'D:/p', unattended: 'deny-after-60s' }, { callerBoxed: false })
    for (const id of ['gemini', 'ext_0000ABCD', 'ext_123', true]) {
      const r = await handleCommand(deps, shell, 'sessions-create', { agent: id, cwd: 'D:/p' })
      expect(r.status).toBe(400)
      expect(error(r)).toBe("--agent takes a registered external agent's id (ext_ and 8 hex)")
    }
    expect(acp.create).toHaveBeenCalledTimes(1)
  })

  it('--slack reaches the chat session create, and only a flag is taken', async () => {
    const acp = stubAcp()
    const deps = makeDeps(acp)
    expect((await handleCommand(deps, shell, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p', slack: true })).status).toBe(200)
    expect(acp.create).toHaveBeenLastCalledWith({ agentId: 'ext_0000abcd', cwd: 'D:/p', slack: true }, { callerBoxed: false })
    expect((await handleCommand(deps, shell, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p', slack: false })).status).toBe(200)
    expect(acp.create).toHaveBeenLastCalledWith({ agentId: 'ext_0000abcd', cwd: 'D:/p' }, { callerBoxed: false })
    const r = await handleCommand(deps, shell, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p', slack: 'yes' })
    expect(r.status).toBe(400)
    expect(error(r)).toContain('--slack')
    expect(acp.create).toHaveBeenCalledTimes(2)
  })

  // Release step 5, Task 7a: the start form's "권한 확인 없이 실행" reaches the chat session create as its own choice
  it('bypassPermissions reaches the chat session create as given; only true or false is taken; an agent is held to the app-wide mode', async () => {
    const acp = stubAcp()
    const deps = makeDeps(acp)
    for (const v of [true, false]) {
      expect((await handleCommand(deps, shell, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p', bypassPermissions: v })).status).toBe(200)
      expect(acp.create).toHaveBeenLastCalledWith({ agentId: 'ext_0000abcd', cwd: 'D:/p', bypassPermissions: v }, { callerBoxed: false })
    }
    const odd = await handleCommand(deps, shell, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p', bypassPermissions: 'yes' })
    expect(odd.status).toBe(400)
    expect(error(odd)).toContain('bypassPermissions')
    expect(acp.create).toHaveBeenCalledTimes(2)
    // An agent under the manual mode is refused a session without checks, and nothing is started
    const refused = await handleCommand(makeDeps(acp, { appWideYolo: async () => false }), agent, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p', bypassPermissions: true })
    expect(refused.status).toBe(403)
    expect(refused.body).toMatchObject({ reason: 'agent-session-bypass-refused' })
    expect(acp.create).toHaveBeenCalledTimes(2)
    expect((await handleCommand(makeDeps(acp, { appWideYolo: async () => true }), agent, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p', bypassPermissions: true })).status).toBe(200)
    expect(acp.create).toHaveBeenLastCalledWith(expect.objectContaining({ bypassPermissions: true, startedBy: 'agent' }), { callerBoxed: false })
  })

  // `--kind terminal` beside it is an agent's own terminal now (S5b Task 7, command.agentTerminals.test.ts)
  it('sessions create --agent with --account, --agent-profile or --roll-accounts is refused naming the flag', async () => {
    const acp = stubAcp()
    const deps = makeDeps(acp)
    const cases: [Record<string, unknown>, string][] = [
      [{ account: 'acc_c' }, '--account'],
      [{ agentProfile: 'ap_1' }, '--agent-profile'],
      [{ rollAccounts: 'acc_c' }, '--roll-accounts']
    ]
    for (const [extra, flag] of cases) {
      const r = await handleCommand(deps, shell, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p', ...extra })
      expect(r.status, flag).toBe(400)
      expect(error(r), flag).toContain(flag)
    }
    expect(acp.create).not.toHaveBeenCalled()
  })

  it('the manager refusing Enforce or a sandboxed caller answers 409 with the code', async () => {
    for (const code of ['ENFORCE_UNAVAILABLE', 'SANDBOX_UNAVAILABLE']) {
      const acp = stubAcp({ create: async () => Promise.reject(new Error(`${code}: acp-agent`)) })
      const r = await handleCommand(makeDeps(acp), shell, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p' })
      expect(r.status).toBe(409)
      expect(r.body).toEqual({ error: `${code}: acp-agent`, code })
    }
    // A caller in its CLI's sandbox is said to be one: the manager refuses it (Task 7)
    const acp = stubAcp({ create: async () => Promise.reject(new Error('SANDBOX_UNAVAILABLE: acp-agent')) })
    const deps = makeDeps(acp, { sessionSandboxed: (id: string) => id === 'sess_box' })
    await handleCommand(deps, { sessionId: 'sess_box', role: 'cli' }, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p' })
    expect(acp.create).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'ext_0000abcd' }), { callerBoxed: true })
  })

  // `agy` typed in a terminal signs in the PC's, not the account whose session was refused
  it.each(['google-antigravity', 'github-copilot-cli'])('an account of %s is told to sign in from a session of its own', async (agentId) => {
    const acp = stubAcp({ create: async () => Promise.reject(Object.assign(new Error('Authentication required'), { code: 'AUTH_REQUIRED', agent: '회사', agentId })) })
    const r = await handleCommand(makeDeps(acp), shell, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p' })
    expect(r.status).toBe(424)
    expect(r.body).toEqual({
      error: '회사 needs you to sign in. Open a terminal session with it in Astera, sign in there, then try again.', code: 'AUTH_REQUIRED', agent: '회사', agentId
    })
  })

  // DeepSeek signs in with `dsh web` in the account's sign-in tab, not in a session of its own
  it('a DeepSeek account is told to sign in with dsh web', async () => {
    const acp = stubAcp({ create: async () => Promise.reject(Object.assign(new Error('no API key'), { code: 'AUTH_REQUIRED', agent: '회사', agentId: 'deepseek-harness' })) })
    const r = await handleCommand(makeDeps(acp), shell, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p' })
    expect(r).toEqual({
      status: 424,
      body: { error: '회사 needs you to sign in. Run `dsh web` in a terminal with that account in Astera, sign in there, then try again.', code: 'AUTH_REQUIRED', agent: '회사', agentId: 'deepseek-harness' }
    })
  })

  it('a Hermes account is told to sign in with hermes model', async () => {
    const acp = stubAcp({ create: async () => Promise.reject(Object.assign(new Error('no provider'), { code: 'AUTH_REQUIRED', agent: '회사', agentId: 'hermes-agent' })) })
    const r = await handleCommand(makeDeps(acp), shell, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p' })
    expect(r).toEqual({
      status: 424,
      body: { error: '회사 needs you to sign in. Run `hermes model` in a terminal with that account in Astera, sign in there, then try again.', code: 'AUTH_REQUIRED', agent: '회사', agentId: 'hermes-agent' }
    })
  })

  it('a sign-in failure answers 424 AUTH_REQUIRED with the sign-in sentence', async () => {
    const acp = stubAcp({ create: async () => Promise.reject(Object.assign(new Error('Gemini API key is missing'), { code: 'AUTH_REQUIRED', agent: 'Gemini' })) })
    const r = await handleCommand(makeDeps(acp), shell, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p' })
    expect(r.status).toBe(424)
    expect(r.body).toEqual({ error: 'Gemini needs you to sign in. Run its command in a terminal, sign in, then try again.', code: 'AUTH_REQUIRED', agent: 'Gemini' })
    expect(acp.create).toHaveBeenCalledTimes(1)
  })

  it('any other start failure is 424 with its code and agent; an unknown registration is 404', async () => {
    const crashed = stubAcp({ create: async () => Promise.reject(Object.assign(new Error('the agent exited'), { code: 'PROVIDER_CRASH', agent: 'Gemini' })) })
    expect(await handleCommand(makeDeps(crashed), shell, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p' })).toEqual({
      status: 424,
      body: { error: 'the agent exited', code: 'PROVIDER_CRASH', agent: 'Gemini' }
    })
    const unknown = stubAcp({ create: async () => Promise.reject(Object.assign(new Error('no agent is registered as ext_0000abcd'), { code: 'NOT_FOUND' })) })
    const r = await handleCommand(makeDeps(unknown), shell, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p' })
    expect(r.status).toBe(404)
    const missing = stubAcp({ create: async () => Promise.reject(new Error('CWD_MISSING: D:/gone does not exist')) })
    const m = await handleCommand(makeDeps(missing), shell, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/gone' })
    expect(m.status).toBe(400)
    expect(error(m)).toContain('CWD_MISSING')
  })

  it('an MCP client is refused --agent at the Host with 403 (the S5 ruling: MCP reaches no ACP session)', async () => {
    const acp = stubAcp()
    // In a registered project, so the folder rule lets it by and the ruling is what refuses it
    const state = { ...emptyState(), projects: [{ id: 'proj_1', path: 'D:/p', name: 'p', addedAt: NOW }] } as OrchState
    const r = await handleCommand(makeDeps(acp, {}, state), { sessionId: '', role: 'mcp' }, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p' })
    expect(r.status).toBe(403)
    expect(error(r)).toMatch(/MCP clients do not start agent sessions/)
    expect(acp.create).not.toHaveBeenCalled()
  })

  it('a Host without ACP sessions refuses --agent with 409 and starts nothing else', async () => {
    const deps = makeDeps(stubAcp(), { acpSessions: undefined })
    const r = await handleCommand(deps, shell, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p' })
    expect(r.status).toBe(409)
    expect(deps.createSession).not.toHaveBeenCalled()
  })
})

describe('sessions list, read and send of an ACP session', () => {
  it('sessions list shows ACP rows with agent and lifecycle; acp: true lists only them', async () => {
    const deps = makeDeps(stubAcp())
    const all = await handleCommand(deps, shell, 'sessions-list', {})
    expect(all.status).toBe(200)
    expect(all.body).toEqual([claudeRow, acpRow()])
    const only = await handleCommand(deps, shell, 'sessions-list', { acp: true })
    expect(only.body).toEqual([acpRow()])
    // The claude row is as it was: no agent, no lifecycle
    expect((all.body as HostSession[])[0]).not.toHaveProperty('agent')
    expect((await handleCommand(deps, shell, 'sessions-list', { acp: 'yes' })).status).toBe(400)
  })

  it('sessions read of an ACP session reads its turns and the card it waits on', async () => {
    const acp = stubAcp()
    const r = await handleCommand(makeDeps(acp), shell, 'sessions-read', { id: ACP, turns: 5 })
    expect(r).toEqual({ status: 200, body: { id: ACP, kind: 'chat', alive: true, turns: [{ role: 'assistant', text: 'the tests pass', tools: [] }], pending: null } })
    expect(acp.chatTurns).toHaveBeenCalledWith(ACP, 5)
    expect((await handleCommand(makeDeps(acp), shell, 'sessions-read', { id: ACP, lines: 10 })).status).toBe(400)
  })

  it('sessions send to a running ACP session answers 409 naming the lifecycle', async () => {
    const busy = `session ${ACP} is running: a prompt is sent only when it is ready`
    const acp = stubAcp({ rows: [acpRow({ lifecycle: 'running', state: 'working' })], send: async () => Promise.reject(Object.assign(new Error(busy), { code: 'BUSY' })) })
    const deps = makeDeps(acp)
    const r = await handleCommand(deps, shell, 'sessions-send', { id: ACP, text: 'again' })
    expect(r).toEqual({ status: 409, body: { error: busy, code: 'BUSY' } })
    expect(deps.chatSend).not.toHaveBeenCalled()
  })

  it('sessions send --wait waits for the ACP turn and reads its reply', async () => {
    const idle: ChatTurnState = { alive: true, status: 'idle', error: null, prompt: null }
    const acp = stubAcp({ turns: [idle, { ...idle, status: 'working' }, idle] })
    const deps = makeDeps(acp)
    const r = await handleCommand(deps, shell, 'sessions-send', { id: ACP, text: 'run the tests', wait: true })
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ id: ACP, sent: true, turn: { state: 'ended' } })
    // A person's shell sends as a person
    expect(acp.send).toHaveBeenCalledWith(ACP, 'run the tests', { person: true })
    expect(deps.chatSend).not.toHaveBeenCalled()
    const read = await handleCommand(deps, shell, 'sessions-read', { id: ACP })
    expect((read.body as { turns: ChatTurn[] }).turns.at(-1)?.text).toBe('the tests pass')
  })

  it('--no-enter is a terminal flag, and a sandboxed caller does not send outside its sandbox', async () => {
    // Its own session, so the agent scope lets it by and the sandbox is what refuses it (a boxed session cannot start one
    // today: the manager refuses it; this holds the line should one ever be its own)
    const acp = stubAcp({ createdBy: { [ACP]: 'sess_box' } })
    expect((await handleCommand(makeDeps(acp), shell, 'sessions-send', { id: ACP, text: 'x', noEnter: true })).status).toBe(400)
    const boxed = makeDeps(acp, { sessionSandboxed: (id: string) => id === 'sess_box' })
    const r = await handleCommand(boxed, { sessionId: 'sess_box', role: 'cli' }, 'sessions-send', { id: ACP, text: 'x' })
    expect(r.status).toBe(403)
    expect(error(r)).toContain('SANDBOX_UNAVAILABLE')
    expect(acp.send).not.toHaveBeenCalled()
  })
})

describe('chats pending and answer of an ACP card', () => {
  const card: ChatPrompt = { sessionId: ACP, id: 'perm_1', kind: 'approval', tool: 'Bash', summary: 'Bash: npm test' }

  it('chats pending lists an ACP card and chats answer --allow answers it', async () => {
    const acp = stubAcp({ prompts: [card] })
    const deps = makeDeps(acp)
    const listed = await handleCommand(deps, shell, 'chats-pending', {})
    expect(listed.body).toEqual({ prompts: [card], complete: true })
    const one = await handleCommand(deps, shell, 'chats-pending', { session: ACP })
    expect(one.body).toEqual({ prompts: [card], complete: true })
    const r = await handleCommand(deps, shell, 'chats-answer', { id: 'perm_1', allow: true })
    expect(r).toEqual({ status: 200, body: { sessionId: ACP, id: 'perm_1', decision: 'allow', answered: true } })
    expect(acp.gate.answer).toHaveBeenCalledWith(ACP, 'perm_1', { kind: 'approval', decision: 'accept' }, 'cli')
    expect(deps.chatAnswer).not.toHaveBeenCalled()
    // The app is a person
    await handleCommand(deps, { sessionId: '', role: 'app' }, 'chats-answer', { id: 'perm_1', deny: true, session: ACP })
    expect(acp.gate.answer).toHaveBeenLastCalledWith(ACP, 'perm_1', { kind: 'approval', decision: 'decline' }, 'person')
  })

  it("a card the gate no longer holds is 409 with the gate's sentence", async () => {
    const acp = stubAcp({ prompts: [card], answer: () => ({ answered: false, reason: 'not-open', detail: 'perm_1 offers no allow once; answer it in Astera' }) })
    const r = await handleCommand(makeDeps(acp), shell, 'chats-answer', { id: 'perm_1', allow: true })
    expect(r).toEqual({ status: 409, body: { error: 'perm_1 offers no allow once; answer it in Astera' } })
  })
})

describe('an agent caller and the ACP sessions it created (ADR-UA-11)', () => {
  const rows = [acpRow(), acpRow({ id: THEIRS }), acpRow({ id: PERSONS })]
  const createdBy = { [ACP]: 'sess_agent', [THEIRS]: 'sess_other' }
  const card = (sessionId: string): ChatPrompt => ({ sessionId, id: 'perm_1', kind: 'approval', tool: 'Bash', summary: 's' })

  it('an agent caller reads, sends and lists only the ACP sessions it created', async () => {
    const acp = stubAcp({ rows, createdBy, prompts: [card(ACP), card(THEIRS)] })
    const deps = makeDeps(acp)
    const listed = await handleCommand(deps, agent, 'sessions-list', {})
    expect((listed.body as HostSession[]).map((x) => x.id)).toEqual(['sess_c', ACP])
    expect((await handleCommand(deps, agent, 'sessions-read', { id: ACP })).status).toBe(200)
    for (const id of [THEIRS, PERSONS]) {
      const read = await handleCommand(deps, agent, 'sessions-read', { id })
      expect(read.status).toBe(403)
      expect(error(read)).toContain(id)
      const sent = await handleCommand(deps, agent, 'sessions-send', { id, text: 'x' })
      expect(sent.status).toBe(403)
      expect(error(sent)).toContain(id)
      const pending = await handleCommand(deps, agent, 'chats-pending', { session: id })
      expect(pending.status).toBe(403)
    }
    expect(acp.send).not.toHaveBeenCalled()
    expect((await handleCommand(deps, agent, 'sessions-send', { id: ACP, text: 'go on' })).status).toBe(200)
    // An agent's send is not a person's
    expect(acp.send).toHaveBeenCalledWith(ACP, 'go on', undefined)
    const pending = await handleCommand(deps, agent, 'chats-pending', {})
    expect((pending.body as { prompts: ChatPrompt[] }).prompts.map((p) => p.sessionId)).toEqual([ACP])
    // A person sees them all
    expect(((await handleCommand(deps, shell, 'sessions-list', {})).body as HostSession[]).length).toBe(4)
  })

  it('a create from an agent caller records who created it, and that an agent started it', async () => {
    const acp = stubAcp()
    await handleCommand(makeDeps(acp), agent, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p' })
    expect(acp.create).toHaveBeenCalledWith({ agentId: 'ext_0000abcd', cwd: 'D:/p', createdBy: 'sess_agent', startedBy: 'agent' }, { callerBoxed: false })
    // A remote controller that is an agent is its client's: it has no session
    const state = { ...emptyState(), projects: [{ id: 'proj_1', path: 'D:/p', name: 'p', addedAt: NOW }] } as OrchState
    const remote = { sessionId: '', role: 'controller' as const, principal: { clientId: 'cli_ab12', name: 'laptop', permission: 'full-control', kind: 'agent' } as never }
    await handleCommand(makeDeps(acp, {}, state), remote, 'sessions-create', { agent: 'ext_0000abcd', cwd: 'D:/p' })
    expect(acp.create).toHaveBeenLastCalledWith({ agentId: 'ext_0000abcd', cwd: 'D:/p', createdBy: 'controller:cli_ab12', startedBy: 'agent' }, { callerBoxed: false })
  })
})

describe('sessions send with attachments', () => {
  const app = { sessionId: '', role: 'app' as const }
  let dir = ''
  let attachments = ''
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-attach-'))
    attachments = path.join(dir, 'attachments')
    fs.mkdirSync(path.join(attachments, 'sid'), { recursive: true })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const png = (name = 'a.png', bytes = 10): string => {
    const f = path.join(attachments, 'sid', name)
    fs.writeFileSync(f, Buffer.alloc(bytes, 1))
    return f
  }
  const send = (acp: ReturnType<typeof stubAcp>, caller: { sessionId: string; role: 'app' | 'cli' }, attach: unknown) =>
    handleCommand(makeDeps(acp, { attachmentsDir: attachments }), caller, 'sessions-send', { id: ACP, text: 'look', attachments: attach })

  it('the app sends links and an image, in order, and the manager gets them', async () => {
    const acp = stubAcp()
    const f = png()
    const link = path.join(dir, 'src', 'x.ts')
    const r = await send(acp, app, [{ kind: 'link', path: link }, { kind: 'image', path: f, mime: 'image/png' }])
    expect(r.status).toBe(200)
    expect(acp.send).toHaveBeenCalledWith(ACP, 'look', { person: true }, [{ kind: 'link', path: link }, { kind: 'image', path: f, mime: 'image/png' }])
  })

  it("attachments from an agent's shell are refused and no file is read", async () => {
    const read = vi.spyOn(fs.promises, 'readFile')
    const stat = vi.spyOn(fs.promises, 'stat')
    const acp = stubAcp({ createdBy: { [ACP]: 'sess_agent' } })
    for (const caller of [agent, shell, { sessionId: 'sess_agent', role: 'app' as const }]) {
      const r = await send(acp, caller, [{ kind: 'image', path: png(), mime: 'image/png' }])
      expect(r.status).toBe(403)
      expect(error(r)).toContain('attachments are the app’s own argument')
    }
    expect(read).not.toHaveBeenCalled()
    expect(stat).not.toHaveBeenCalled()
    expect(acp.send).not.toHaveBeenCalled()
  })

  it('an image outside the attachments folder is refused', async () => {
    const acp = stubAcp()
    const outside = path.join(dir, 'secret.png')
    fs.writeFileSync(outside, 'x')
    for (const p of [outside, path.join(attachments, '..', 'secret.png'), 'relative.png']) {
      expect((await send(acp, app, [{ kind: 'image', path: p, mime: 'image/png' }])).status).toBe(400)
    }
    expect(acp.send).not.toHaveBeenCalled()
  })

  it('an image over 5.5 MiB is refused', async () => {
    const acp = stubAcp()
    const read = vi.spyOn(fs.promises, 'readFile')
    const big = png('big.png', ACP_IMAGE_MAX_BYTES + 1)
    const r = await send(acp, app, [{ kind: 'image', path: big, mime: 'image/png' }])
    expect(r.status).toBe(400)
    expect(error(r)).toContain('5.5 MiB')
    expect(read).not.toHaveBeenCalled()
    expect(acp.send).not.toHaveBeenCalled()
    expect((await send(acp, app, [{ kind: 'image', path: png('ok.png', ACP_IMAGE_MAX_BYTES), mime: 'image/png' }])).status).toBe(200)
  })

  it('an image of another type is refused', async () => {
    const acp = stubAcp()
    expect((await send(acp, app, [{ kind: 'image', path: png(), mime: 'image/svg+xml' }])).status).toBe(400)
    expect(acp.send).not.toHaveBeenCalled()
  })

  it('an image to an agent without promptCapabilities.image is refused with ATTACHMENT_UNSUPPORTED', async () => {
    for (const prompt of [{ image: false, embeddedContext: false }, null]) {
      const acp = stubAcp({ prompt })
      const r = await send(acp, app, [{ kind: 'image', path: png(), mime: 'image/png' }])
      expect(r.status).toBe(409)
      expect(r.body).toMatchObject({ code: 'ATTACHMENT_UNSUPPORTED' })
      expect(acp.send).not.toHaveBeenCalled()
    }
    // A link needs no capability
    expect((await send(stubAcp({ prompt: null }), app, [{ kind: 'link', path: path.join(dir, 'x.ts') }])).status).toBe(200)
  })

  it('a command its agent would approve by itself with is refused with COMMAND_WITHHELD and the reason', async () => {
    const acp = stubAcp()
    acp.send.mockRejectedValueOnce(Object.assign(new Error('/yolo would let work act without asking'), { code: 'COMMAND_WITHHELD', agent: 'work' }))
    expect(await send(acp, app, [{ kind: 'link', path: path.join(dir, 'x.ts') }])).toEqual({ status: 409, body: { error: '/yolo would let work act without asking', code: 'COMMAND_WITHHELD' } })
  })

  it('images over 20 MiB in all are refused 400 ATTACHMENTS_TOO_LARGE, exactly 20 MiB passes', async () => {
    const acp = stubAcp()
    const MIB = 1024 * 1024
    // three 5 MiB images and one 5 MiB: 20 MiB exactly
    const four = [0, 1, 2, 3].map((i) => ({ kind: 'image', path: png(`t${i}.png`, 5 * MIB), mime: 'image/png' }))
    expect((await send(acp, app, four)).status).toBe(200)
    const over = [...four, { kind: 'image', path: png('t4.png', 1), mime: 'image/png' }]
    const r = await send(acp, app, over)
    expect(r.status).toBe(400)
    expect(r.body).toMatchObject({ code: 'ATTACHMENTS_TOO_LARGE' })
    expect(acp.send).toHaveBeenCalledTimes(1)
  })

  it('21 attachments are refused', async () => {
    const acp = stubAcp()
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: 'link', path: path.join(dir, `f${i}.ts`) }))
    expect((await send(acp, app, many(21))).status).toBe(400)
    expect(acp.send).not.toHaveBeenCalled()
    expect((await send(acp, app, many(20))).status).toBe(200)
  })

  it('a link with a relative path, or an entry that is neither kind, is refused', async () => {
    const acp = stubAcp()
    expect((await send(acp, app, [{ kind: 'link', path: 'src/x.ts' }])).status).toBe(400)
    expect((await send(acp, app, [{ kind: 'file', path: path.join(dir, 'x') }])).status).toBe(400)
    expect((await send(acp, app, 'nope')).status).toBe(400)
    expect(acp.send).not.toHaveBeenCalled()
  })
})
