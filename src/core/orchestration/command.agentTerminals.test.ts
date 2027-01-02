// Agent terminal sessions through the sessions commands (S5b Task 7): `sessions create --agent <ext> --kind terminal`
// starts a registered Antigravity or OpenCode agent in a Host terminal, through the Host's agent terminal manager, and
// its refusals answer as an ACP start's do. `--agent` without `--kind` stays the ACP chat. The manager is a stub here
// (the port is command.ts's AgentTerminalsPort); its own behaviour is host/agentTerminals.test.ts's, and the whole path
// through the Host's sessions (list, read, send, a send's wait) is host/agentTerminals.commands.test.ts's.
import { describe, it, expect, vi } from 'vitest'
import { handleCommand, type AgentTerminalsPort, type HostSession, type OrchServerDeps } from './command'
import { emptyState, type OrchState } from './state'

const NOW = '2026-12-11T00:00:00.000Z'
const AGT = 'agt_0123456789ab'
const ACP = 'acp_0123456789ab'
const AGY = 'ext_0000a9a9'

const agentRow = (over: Partial<HostSession> = {}): HostSession => ({
  id: AGT,
  kind: 'terminal',
  title: null,
  accountId: null,
  cwd: 'D:/p',
  alive: true,
  state: 'unknown',
  ptyId: 'pty-agt',
  agent: { id: 'google-antigravity', instanceId: AGY, name: 'Google Antigravity', adapter: 'pty' },
  sources: { status: 'osc7501', prompt: 'osc7501', usage: 'agent-statusline', conversation: 'none' },
  ...over
})
const acpRow: HostSession = {
  id: ACP,
  kind: 'chat',
  title: 'gem',
  accountId: null,
  cwd: 'D:/p',
  alive: true,
  state: 'waiting',
  agent: { id: 'gemini', instanceId: 'ext_0000abcd', name: 'Gemini', adapter: 'acp' },
  lifecycle: 'ready'
}
const claudeRow: HostSession = { id: 'sess_c', kind: 'terminal', title: 't', accountId: 'acc_c', cwd: 'D:/p', alive: true, state: 'waiting' }

const coded = (message: string, code: string, agent?: string): Error => Object.assign(new Error(message), { code, ...(agent ? { agent } : {}) })

const stubTerminals = (o: { create?: AgentTerminalsPort['create']; rows?: HostSession[] } = {}) => ({
  create: vi.fn(o.create ?? (async () => agentRow())),
  list: vi.fn(() => o.rows ?? [agentRow()])
})
const stubAcp = () => ({
  rows: vi.fn(() => [acpRow]),
  has: vi.fn((id: string) => id === ACP),
  record: vi.fn(() => ({})),
  create: vi.fn(async () => acpRow),
  send: vi.fn(async () => ({ sent: true as const })),
  turnOf: vi.fn(() => undefined),
  chatTurns: vi.fn(async () => []),
  gate: { prompts: vi.fn(() => []), open: vi.fn(() => []), answer: vi.fn(() => ({ answered: true as const })) }
})

const makeDeps = (
  terminals: ReturnType<typeof stubTerminals> | undefined,
  extra: Partial<OrchServerDeps> = {},
  state?: OrchState
): OrchServerDeps & { acp: ReturnType<typeof stubAcp> } => {
  const box = { state: state ?? emptyState() }
  const acp = stubAcp()
  return {
    getState: () => box.state,
    setState: async (next: OrchState) => {
      box.state = next
    },
    listAccounts: () => [{ id: 'acc_c', label: 'C', provider: 'claude' as const }],
    now: () => NOW,
    // The Host's terminal sessions join the agent terminals' rows (host/sessions.ts registrySessions)
    listSessions: async () => [claudeRow, ...(terminals?.list() ?? [])],
    readSession: async () => ({ cols: 80, rows: 24, screen: [], scrollback: [] }),
    sendSession: vi.fn(async () => {}),
    readChat: vi.fn(async () => []),
    chatSend: vi.fn(async () => ({ sent: true as const })),
    chatTurn: vi.fn(async () => undefined),
    sessionTurn: vi.fn(async () => ({ alive: true, state: 'waiting' as const, prompt: null })),
    createSession: vi.fn(async () => claudeRow),
    acpSessions: acp,
    acp,
    ...(terminals ? { agentTerminals: terminals } : {}),
    ...extra
  } as unknown as OrchServerDeps & { acp: ReturnType<typeof stubAcp> }
}

const shell = { sessionId: '', role: 'cli' as const }
const agent = { sessionId: 'sess_agent', role: 'cli' as const }
const error = (r: { body: unknown }): string => (r.body as { error: string }).error

describe('sessions create --agent --kind terminal', () => {
  it('sessions create --agent <agy ext> --kind terminal returns a terminal row', async () => {
    const terminals = stubTerminals()
    const deps = makeDeps(terminals)
    const r = await handleCommand(deps, shell, 'sessions-create', { agent: AGY, kind: 'terminal', cwd: 'D:/p', title: 'agy' })
    expect(r).toEqual({ status: 200, body: agentRow() })
    // A person's shell: no creator, not started by an agent
    expect(terminals.create).toHaveBeenCalledWith({ agentId: AGY, cwd: 'D:/p', title: 'agy' }, { callerBoxed: false })
    expect(deps.acp.create).not.toHaveBeenCalled()
    expect(deps.createSession).not.toHaveBeenCalled()
    // From an agent session it is that session's, and an agent started it
    await handleCommand(deps, agent, 'sessions-create', { agent: AGY, kind: 'terminal', cwd: 'D:/p' })
    expect(terminals.create).toHaveBeenLastCalledWith({ agentId: AGY, cwd: 'D:/p', createdBy: 'sess_agent', startedBy: 'agent' }, { callerBoxed: false })
    // A caller in its CLI's sandbox is said to be one: the manager refuses it
    const boxed = makeDeps(terminals, { sessionSandboxed: (id: string) => id === 'sess_box' })
    await handleCommand(boxed, { sessionId: 'sess_box', role: 'cli' }, 'sessions-create', { agent: AGY, kind: 'terminal', cwd: 'D:/p' })
    expect(terminals.create).toHaveBeenLastCalledWith(expect.objectContaining({ agentId: AGY }), { callerBoxed: true })
  })

  // Release step 5, Task 7a: the start form's "권한 확인 없이 실행" reaches the manager as the session's own choice
  it('bypassPermissions reaches the terminal create as given, and only true or false is taken', async () => {
    const terminals = stubTerminals()
    const deps = makeDeps(terminals)
    for (const v of [true, false]) {
      expect((await handleCommand(deps, shell, 'sessions-create', { agent: AGY, kind: 'terminal', cwd: 'D:/p', bypassPermissions: v })).status).toBe(200)
      expect(terminals.create).toHaveBeenLastCalledWith({ agentId: AGY, cwd: 'D:/p', bypassPermissions: v }, { callerBoxed: false })
    }
    for (const v of ['true', 1, null]) {
      const r = await handleCommand(deps, shell, 'sessions-create', { agent: AGY, kind: 'terminal', cwd: 'D:/p', bypassPermissions: v })
      expect(r.status).toBe(400)
      expect(error(r)).toContain('bypassPermissions')
    }
    expect(terminals.create).toHaveBeenCalledTimes(2)
  })

  it("an agent asks a session without permission checks only while the app-wide mode skips them, as for a profile", async () => {
    const terminals = stubTerminals()
    const ask = (deps: OrchServerDeps, bypassPermissions: boolean) => handleCommand(deps, agent, 'sessions-create', { agent: AGY, kind: 'terminal', cwd: 'D:/p', bypassPermissions })
    // Manual, or no way to read the mode: refused, nothing started
    for (const extra of [{ appWideYolo: async () => false }, {}]) {
      const r = await ask(makeDeps(terminals, extra), true)
      expect(r.status).toBe(403)
      expect(r.body).toMatchObject({ reason: 'agent-session-bypass-refused' })
      expect(error(r)).toContain('Run agents without permission checks')
    }
    const unread = await ask(makeDeps(terminals, { appWideYolo: async () => Promise.reject(new Error('app-settings.json is damaged')) }), true)
    expect(unread.status).toBe(409)
    expect(error(unread)).toContain('damaged')
    expect(terminals.create).not.toHaveBeenCalled()
    // Asking checks, or the app-wide mode already skips them: started
    expect((await ask(makeDeps(terminals, { appWideYolo: async () => false }), false)).status).toBe(200)
    expect(terminals.create).toHaveBeenLastCalledWith(expect.objectContaining({ bypassPermissions: false, startedBy: 'agent' }), { callerBoxed: false })
    expect((await ask(makeDeps(terminals, { appWideYolo: async () => true }), true)).status).toBe(200)
    expect(terminals.create).toHaveBeenLastCalledWith(expect.objectContaining({ bypassPermissions: true, startedBy: 'agent' }), { callerBoxed: false })
    // A person is not asked
    expect((await handleCommand(makeDeps(terminals, { appWideYolo: async () => false }), shell, 'sessions-create', { agent: AGY, kind: 'terminal', cwd: 'D:/p', bypassPermissions: true })).status).toBe(200)
  })

  it('--agent without --kind, or with --kind chat, stays the ACP conversation', async () => {
    const terminals = stubTerminals()
    const deps = makeDeps(terminals)
    expect((await handleCommand(deps, shell, 'sessions-create', { agent: AGY, cwd: 'D:/p' })).body).toEqual(acpRow)
    expect((await handleCommand(deps, shell, 'sessions-create', { agent: AGY, kind: 'chat', cwd: 'D:/p' })).body).toEqual(acpRow)
    expect(deps.acp.create).toHaveBeenCalledTimes(2)
    expect(terminals.create).not.toHaveBeenCalled()
    const odd = await handleCommand(deps, shell, 'sessions-create', { agent: AGY, kind: 'window', cwd: 'D:/p' })
    expect(odd.status).toBe(400)
  })

  it('--kind terminal with --prompt is refused 2', async () => {
    const terminals = stubTerminals()
    const deps = makeDeps(terminals)
    const r = await handleCommand(deps, shell, 'sessions-create', { agent: AGY, kind: 'terminal', cwd: 'D:/p', prompt: 'run the tests' })
    expect(r.status).toBe(400)
    expect(error(r)).toContain('--prompt')
    expect(error(r)).toContain('starts without a prompt')
    // --unattended is a chat's: a terminal agent asks in its own screen
    const unattended = await handleCommand(deps, shell, 'sessions-create', { agent: AGY, kind: 'terminal', cwd: 'D:/p', unattended: 'hold' })
    expect(unattended.status).toBe(400)
    expect(error(unattended)).toContain('--unattended')
    // The flags of an account's session are refused beside it as beside a chat
    const account = await handleCommand(deps, shell, 'sessions-create', { agent: AGY, kind: 'terminal', cwd: 'D:/p', account: 'acc_c' })
    expect(account.status).toBe(400)
    expect(error(account)).toContain('--account')
    expect(terminals.create).not.toHaveBeenCalled()
  })

  it("the manager's refusals answer as an ACP start's do: a preset that opens no terminal is 2 naming the ones that do", async () => {
    const refused = async (e: Error) => {
      const deps = makeDeps(stubTerminals({ create: async () => Promise.reject(e) }))
      return handleCommand(deps, shell, 'sessions-create', { agent: AGY, kind: 'terminal', cwd: 'D:/p' })
    }
    const gemini = await refused(coded('Gemini CLI does not open in a terminal: only Copilot CLI, OpenCode and Google Antigravity do', 'UNSUPPORTED_AGENT'))
    expect(gemini).toEqual({
      status: 400,
      body: { error: 'Gemini CLI does not open in a terminal: only Copilot CLI, OpenCode and Google Antigravity do', code: 'UNSUPPORTED_AGENT' }
    })
    expect((await refused(coded(`no agent is registered as ${AGY}`, 'NOT_FOUND'))).status).toBe(404)
    const missing = await refused(new Error('CWD_MISSING: D:/gone does not exist'))
    expect(missing.status).toBe(400)
    expect(missing.body).toMatchObject({ code: 'CWD_MISSING' })
    for (const code of ['ENFORCE_UNAVAILABLE', 'SANDBOX_UNAVAILABLE'])
      expect(await refused(new Error(`${code}: agent-terminal`))).toEqual({ status: 409, body: { error: `${code}: agent-terminal`, code } })
    expect(await refused(coded('Google Antigravity could not be started: spawn failed', 'PROVIDER_CRASH', 'Google Antigravity'))).toEqual({
      status: 424,
      body: { error: 'Google Antigravity could not be started: spawn failed', code: 'PROVIDER_CRASH', agent: 'Google Antigravity' }
    })
    expect((await refused(coded('agy 0.1 is older than 0.2', 'UNSUPPORTED_VERSION', 'Google Antigravity'))).status).toBe(424)
    // The settings file it could not read: the start is refused, nothing was started
    const unread = await refused(coded('EACCES: permission denied', 'EACCES'))
    expect(unread.status).toBe(400)
    expect(error(unread)).toContain('could not start the session')
  })

  describe('a new terminal on a past conversation (release step 6, Task 3)', () => {
    const UUID = '0b6f2c1e-9a4d-4e53-8c1a-7d2f5e9b3a10'
    const SES = 'ses_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3'
    // Hermes names its conversations `local-` and 64 hex digits (measured on 1.0.7's state.db)
    const HERMES = 'local-eaf87ceca41a6e7ea0aff784bbaa570f29cb27c8a65e5a2bedac382f9630034f'
    const start = (args: Record<string, unknown>, terminals = stubTerminals(), who: typeof shell = shell) => {
      const deps = makeDeps(terminals)
      return handleCommand(deps, who, 'sessions-create', { agent: AGY, kind: 'terminal', cwd: 'D:/p', ...args }).then((r) => ({ r, terminals, deps }))
    }

    it('passes the conversation and its store to the manager, from a person and from an agent alike, a UUID lower-cased as its agent keeps it', async () => {
      for (const [id, store, passed] of [[UUID, 'agy', UUID], [UUID.toUpperCase(), 'agy', UUID], [UUID, 'copilot', UUID], [UUID.toUpperCase(), 'copilot', UUID], [UUID.toUpperCase(), 'grok-v1', UUID], [UUID, 'grok-v2', UUID], [UUID.toUpperCase(), 'qwen', UUID], [`session_${UUID}`, 'kimi', `session_${UUID}`], ['My-own_1', 'pi', 'My-own_1'], [SES, 'opencode-v1', SES], [SES, 'opencode-v2', SES], [HERMES, 'hermes', HERMES]] as const) {
        const { r, terminals } = await start({ conversation: id, conversationStore: store })
        expect(r.status).toBe(200)
        expect(terminals.create).toHaveBeenCalledWith({ agentId: AGY, cwd: 'D:/p', conversation: { id: passed, store } }, { callerBoxed: false })
      }
      const { terminals } = await start({ conversation: UUID, conversationStore: 'agy' }, stubTerminals(), agent)
      expect(terminals.create).toHaveBeenCalledWith(expect.objectContaining({ conversation: { id: UUID, store: 'agy' }, startedBy: 'agent' }), { callerBoxed: false })
    })

    it('takes both flags or neither', async () => {
      for (const only of [{ conversation: UUID }, { conversationStore: 'agy' }]) {
        const { r, terminals } = await start(only)
        expect(r.status).toBe(400)
        expect(error(r)).toContain('--conversation')
        expect(terminals.create).not.toHaveBeenCalled()
      }
      const deps = makeDeps(stubTerminals())
      const r = await handleCommand(deps, shell, 'sessions-create', { agent: AGY, cwd: 'D:/p', conversation: UUID })
      expect(r.status).toBe(400)
      expect(deps.acp.create).not.toHaveBeenCalled()
    })

    // Round 3, R10: History's 세션 이어하기 › 대화 opens the conversation in a new chat session
    it('a chat start takes the conversation too and passes it to the ACP manager, checked as a terminal’s', async () => {
      for (const kind of ['chat', undefined]) {
        const deps = makeDeps(stubTerminals())
        const r = await handleCommand(deps, shell, 'sessions-create', { agent: AGY, ...(kind ? { kind } : {}), cwd: 'D:/p', title: '쿠폰 오류', conversation: UUID.toUpperCase(), conversationStore: 'agy' })
        expect(r.status).toBe(200)
        expect(deps.acp.create).toHaveBeenCalledWith({ agentId: AGY, cwd: 'D:/p', title: '쿠폰 오류', conversation: { id: UUID, store: 'agy' } }, { callerBoxed: false })
      }
      const deps = makeDeps(stubTerminals())
      const r = await handleCommand(deps, shell, 'sessions-create', { agent: AGY, kind: 'chat', cwd: 'D:/p', conversation: UUID, conversationStore: 'opencode-v2' })
      expect(r.status).toBe(400)
      expect(deps.acp.create).not.toHaveBeenCalled()
    })

    it("a chat start's conversation refusals answer as a terminal's", async () => {
      const refused = async (e: Error) => {
        const deps = makeDeps(stubTerminals())
        deps.acp.create.mockImplementation(async () => Promise.reject(e))
        return handleCommand(deps, shell, 'sessions-create', { agent: AGY, cwd: 'D:/p', conversation: UUID, conversationStore: 'agy' })
      }
      expect(await refused(coded('x', 'CONVERSATION_AGENT_MISMATCH'))).toEqual({ status: 400, body: { error: 'x', code: 'CONVERSATION_AGENT_MISMATCH' } })
      expect(await refused(coded('y', 'CONVERSATION_VERSION_UNKNOWN'))).toEqual({ status: 409, body: { error: 'y', code: 'CONVERSATION_VERSION_UNKNOWN' } })
      const mismatch = Object.assign(coded('z', 'CONVERSATION_STORE_MISMATCH'), { details: { store: 'opencode-v1', agentMajor: 2 } })
      expect(await refused(mismatch)).toEqual({ status: 409, body: { error: 'z', code: 'CONVERSATION_STORE_MISMATCH', details: { store: 'opencode-v1', agentMajor: 2 } } })
      const open = Object.assign(coded('o', 'CONVERSATION_OPEN'), { details: { sessionId: 'agt_0123456789ab' } })
      expect(await refused(open)).toEqual({ status: 409, body: { error: 'o', code: 'CONVERSATION_OPEN', details: { sessionId: 'agt_0123456789ab' } } })
      // An agent that offers no way to open it is the agent's own failure, named
      expect(await refused(coded('u', 'UNSUPPORTED_CAPABILITY', 'Google Antigravity'))).toEqual({ status: 424, body: { error: 'u', code: 'UNSUPPORTED_CAPABILITY', agent: 'Google Antigravity' } })
      // Round 3 fix round, H2: and one that refused the conversation itself (its error answer to session/load or resume)
      expect(await refused(coded('r', 'CONVERSATION_REFUSED', 'Google Antigravity'))).toEqual({ status: 424, body: { error: 'r', code: 'CONVERSATION_REFUSED', agent: 'Google Antigravity' } })
    })

    it('refuses a store it does not know and an id that does not fit its store', async () => {
      const bad: Array<Record<string, unknown>> = [
        { conversation: UUID, conversationStore: 'claude' },
        { conversation: UUID, conversationStore: 7 },
        { conversation: SES, conversationStore: 'agy' },
        { conversation: SES, conversationStore: 'copilot' },
        { conversation: UUID, conversationStore: 'opencode-v2' },
        { conversation: SES, conversationStore: 'grok-v2' },
        { conversation: '--yolo', conversationStore: 'pi' },
        { conversation: '../x', conversationStore: 'kimi' },
        { conversation: '--resume', conversationStore: 'hermes' },
        { conversation: UUID.slice(1), conversationStore: 'agy' },
        { conversation: UUID + '0', conversationStore: 'agy' },
        { conversation: 'ses_short', conversationStore: 'opencode-v1' },
        { conversation: 'ses_' + 'a'.repeat(41), conversationStore: 'opencode-v2' },
        { conversation: 'ses_' + 'a'.repeat(19) + '-', conversationStore: 'opencode-v2' },
        { conversation: '', conversationStore: 'agy' }
      ]
      for (const a of bad) {
        const { r, terminals } = await start(a)
        expect(r.status, JSON.stringify(a)).toBe(400)
        expect(terminals.create).not.toHaveBeenCalled()
      }
    })

    it('a prompt beside a conversation is refused as it is beside any terminal start', async () => {
      const { r, terminals } = await start({ conversation: UUID, conversationStore: 'agy', prompt: 'go' })
      expect(r.status).toBe(400)
      expect(error(r)).toContain('--prompt')
      expect(terminals.create).not.toHaveBeenCalled()
    })

    it("the manager's conversation refusals: a store of the other agent is 400, a version mismatch or unknown is 409 with its details", async () => {
      const refused = async (e: Error) => (await start({ conversation: UUID, conversationStore: 'agy' }, stubTerminals({ create: async () => Promise.reject(e) }))).r
      expect(await refused(coded('x', 'CONVERSATION_AGENT_MISMATCH'))).toEqual({ status: 400, body: { error: 'x', code: 'CONVERSATION_AGENT_MISMATCH' } })
      expect(await refused(coded('y', 'CONVERSATION_VERSION_UNKNOWN'))).toEqual({ status: 409, body: { error: 'y', code: 'CONVERSATION_VERSION_UNKNOWN' } })
      const mismatch = Object.assign(coded('z', 'CONVERSATION_STORE_MISMATCH'), { details: { store: 'opencode-v1', agentMajor: 2 } })
      expect(await refused(mismatch)).toEqual({ status: 409, body: { error: 'z', code: 'CONVERSATION_STORE_MISMATCH', details: { store: 'opencode-v1', agentMajor: 2 } } })
      // A conversation a running session holds names that session
      const open = Object.assign(coded('o', 'CONVERSATION_OPEN'), { details: { sessionId: 'agt_0123456789ab' } })
      expect(await refused(open)).toEqual({ status: 409, body: { error: 'o', code: 'CONVERSATION_OPEN', details: { sessionId: 'agt_0123456789ab' } } })
    })
  })

  // Release step 7, Task 5 (ruling 8): History's 세션 이어하기 briefs a new terminal agent session with the continue memo's
  // one-line pointer, on its command line. Only the app sends it; the CLI's --prompt stays refused on a terminal agent
  describe("the app's first prompt for a terminal agent (release step 7, Task 5)", () => {
    const app = { sessionId: '', role: 'app' as const }
    const LINE =
      'Continue this session: re-read the resume briefing the app just wrote to C:\\Users\\p\\AppData\\Roaming\\Astera\\tab-resume\\continue-1.md, then carry on from where the work already stands.'
    const create = (who: Parameters<typeof handleCommand>[1], args: Record<string, unknown>, terminals = stubTerminals()) => {
      const deps = makeDeps(terminals)
      return handleCommand(deps, who, 'sessions-create', { agent: AGY, kind: 'terminal', cwd: 'D:/p', ...args }).then((r) => ({ r, terminals, deps }))
    }

    it("reaches the manager as the start's initial prompt", async () => {
      const { r, terminals } = await create(app, { firstPrompt: LINE, bypassPermissions: false })
      expect(r.status).toBe(200)
      expect(terminals.create).toHaveBeenCalledWith({ agentId: AGY, cwd: 'D:/p', bypassPermissions: false, initialPrompt: LINE }, { callerBoxed: false })
      // Up to 1000 characters
      const long = 'x'.repeat(1000)
      expect((await create(app, { firstPrompt: long })).terminals.create).toHaveBeenCalledWith({ agentId: AGY, cwd: 'D:/p', initialPrompt: long }, { callerBoxed: false })
    })

    it('is refused 403 from any caller but the app, and nothing starts', async () => {
      const callers: Array<Parameters<typeof handleCommand>[1]> = [
        shell,
        agent,
        { sessionId: '', role: 'mcp' },
        { sessionId: '', role: 'controller' },
        { sessionId: '', role: 'plugin' },
        { sessionId: '' },
        // An agent's session on the app's connection is not the app
        { sessionId: 'sess_agent', role: 'app' }
      ]
      for (const who of callers) {
        const { r, terminals } = await create(who, { firstPrompt: LINE })
        expect(r.status, JSON.stringify(who)).toBe(403)
        expect(error(r)).toContain('firstPrompt')
        expect(terminals.create).not.toHaveBeenCalled()
      }
    })

    it('is one line of at most 1000 characters with no control characters, else 400', async () => {
      for (const v of ['line one\nline two', 'a\rb', 'a\tb', 'a\x1b[31mb', 'a\x00b', 'a\x7fb', 'a\u0085b', 'a\u2028b', 'x'.repeat(1001), '', '   ', 7, null, { text: 'x' }]) {
        const { r, terminals } = await create(app, { firstPrompt: v })
        expect(r.status, JSON.stringify(v)).toBe(400)
        expect(error(r)).toContain('firstPrompt')
        expect(terminals.create).not.toHaveBeenCalled()
      }
    })

    it('is for a new terminal: a chat start, and a start on a past conversation, refuse it', async () => {
      for (const kind of ['chat', undefined]) {
        const deps = makeDeps(stubTerminals())
        const r = await handleCommand(deps, app, 'sessions-create', { agent: AGY, ...(kind ? { kind } : {}), cwd: 'D:/p', firstPrompt: LINE })
        expect(r.status).toBe(400)
        expect(error(r)).toContain('firstPrompt')
        expect(deps.acp.create).not.toHaveBeenCalled()
      }
      const { r, terminals } = await create(app, { firstPrompt: LINE, conversation: '0b6f2c1e-9a4d-4e53-8c1a-7d2f5e9b3a10', conversationStore: 'agy' })
      expect(r.status).toBe(400)
      expect(terminals.create).not.toHaveBeenCalled()
    })

    it("forwards an app's limitResume (release step 9)", async () => {
      const { r, terminals } = await create(app, { limitResume: { prompt: '  keep going  ' } })
      expect(r.status).toBe(200)
      expect(terminals.create).toHaveBeenCalledWith({ agentId: AGY, cwd: 'D:/p', limitResume: { prompt: 'keep going' } }, { callerBoxed: false })
      expect((await create(app, { limitResume: {} })).terminals.create).toHaveBeenCalledWith({ agentId: AGY, cwd: 'D:/p', limitResume: {} }, { callerBoxed: false })
      expect((await create(app, { limitResume: { prompt: 'x'.repeat(500) } })).r.status).toBe(200)
    })

    it('refuses limitResume from an agent caller, and any caller but the app', async () => {
      for (const who of [shell, agent, { sessionId: '', role: 'mcp' as const }, { sessionId: '', role: 'controller' as const }, { sessionId: 'sess_agent', role: 'app' as const }]) {
        const { r, terminals } = await create(who, { limitResume: {} })
        expect(r.status, JSON.stringify(who)).toBe(403)
        expect(error(r)).toContain('limitResume')
        expect(terminals.create).not.toHaveBeenCalled()
      }
    })

    it('refuses a prompt over 500 characters, and a limitResume that is no object', async () => {
      for (const v of [{ prompt: 'x'.repeat(501) }, { prompt: 7 }, 'on', true, null, []]) {
        const { r, terminals } = await create(app, { limitResume: v })
        expect(r.status, JSON.stringify(v)).toBe(400)
        expect(error(r)).toContain('limitResume')
        expect(terminals.create).not.toHaveBeenCalled()
      }
    })

    it('drops a blank prompt', async () => {
      const { terminals } = await create(app, { limitResume: { prompt: '   ' } })
      expect(terminals.create).toHaveBeenCalledWith({ agentId: AGY, cwd: 'D:/p', limitResume: {} }, { callerBoxed: false })
    })

    it("answers the manager's LIMIT_RESUME_UNSUPPORTED as 409", async () => {
      const terminals = stubTerminals({ create: async () => { throw Object.assign(new Error('no'), { code: 'LIMIT_RESUME_UNSUPPORTED' }) } })
      const { r } = await create(app, { limitResume: {} }, terminals)
      expect(r).toEqual({ status: 409, body: { error: 'no', code: 'LIMIT_RESUME_UNSUPPORTED' } })
    })

    it("the CLI's --prompt on a terminal agent stays refused, from the app too", async () => {
      for (const who of [shell, app]) {
        const { r, terminals } = await create(who, { prompt: 'run the tests' })
        expect(r.status).toBe(400)
        expect(error(r)).toContain('--prompt')
        expect(terminals.create).not.toHaveBeenCalled()
      }
    })
  })

  it('MCP create stays refused', async () => {
    const terminals = stubTerminals()
    // In a registered project, so the folder rule lets it by and the S5 ruling is what refuses it
    const state = { ...emptyState(), projects: [{ id: 'proj_1', path: 'D:/p', name: 'p', addedAt: NOW }] } as OrchState
    const r = await handleCommand(makeDeps(terminals, {}, state), { sessionId: '', role: 'mcp' }, 'sessions-create', {
      agent: AGY,
      kind: 'terminal',
      cwd: 'D:/p'
    })
    expect(r.status).toBe(403)
    expect(error(r)).toMatch(/MCP clients do not start agent sessions/)
    expect(terminals.create).not.toHaveBeenCalled()
  })

  it('a caller with no agent terminals (the app\'s own copy of the command layer) answers 409 and starts nothing', async () => {
    const deps = makeDeps(undefined)
    const r = await handleCommand(deps, shell, 'sessions-create', { agent: AGY, kind: 'terminal', cwd: 'D:/p' })
    expect(r.status).toBe(409)
    expect(deps.acp.create).not.toHaveBeenCalled()
    expect(deps.createSession).not.toHaveBeenCalled()
  })
})

describe('sessions list and send of an agent terminal session', () => {
  it('sessions list shows its row with the terminals; --acp lists it with the ACP sessions, the agent sessions started with --agent', async () => {
    const deps = makeDeps(stubTerminals())
    const all = await handleCommand(deps, shell, 'sessions-list', {})
    expect((all.body as HostSession[]).map((x) => x.id)).toEqual(['sess_c', AGT, ACP])
    const agents = await handleCommand(deps, shell, 'sessions-list', { acp: true })
    expect((agents.body as HostSession[]).map((x) => x.id).sort()).toEqual([ACP, AGT].sort())
    // A terminal agent session is a terminal session to every caller (S5b ruling R9): an agent session lists it too
    const fromAgent = await handleCommand(deps, agent, 'sessions-list', { acp: true })
    expect((fromAgent.body as HostSession[]).map((x) => x.id)).toContain(AGT)
    // --status filters it as any row
    const ended = await handleCommand(deps, shell, 'sessions-list', { acp: true, status: 'ended' })
    expect(ended.body).toEqual([])
  })

  it('sessions send --wait to an agent terminal whose launch has no status source is refused 6 before anything is typed', async () => {
    const quiet = agentRow({
      agent: { id: 'opencode', instanceId: 'ext_0000c0de', name: 'OpenCode', adapter: 'pty' },
      sources: { status: 'none', prompt: 'none', usage: 'none', conversation: 'none' }
    })
    const deps = makeDeps(stubTerminals({ rows: [quiet] }))
    const r = await handleCommand(deps, shell, 'sessions-send', { id: AGT, text: 'go', wait: true })
    expect(r.status).toBe(409)
    expect(error(r)).toContain('cannot be seen')
    expect(deps.sendSession).not.toHaveBeenCalled()
    // Without --wait it types as into any terminal
    expect((await handleCommand(deps, shell, 'sessions-send', { id: AGT, text: 'go' })).body).toEqual({ id: AGT, sent: true, enter: true })
    expect(deps.sendSession).toHaveBeenCalledWith(AGT, 'go', true, { person: true }, expect.any(Function))
  })
})
