// Model profiles through `sessions create` (design 3.3, 3.10): `--model-profile <id|name>` on an OpenCode agent session,
// resolved and refused here before anything starts, then handed to the manager by its id, which reads and checks it
// again (host/agentTerminals.test.ts, host/acpSessions.test.ts). The managers and the store are stubs here.
import { describe, it, expect, vi } from 'vitest'
import { agentTerminalStartRefusal, acpStartRefusal, collabProfileRefusal, handleCommand, type AgentTerminalCreate, type HostSession, type OrchServerDeps } from './command'
import { parseArgs } from './cliArgs'
import { unknownFlagError } from './cliUsage'
import { refusalDetailsOf } from './cliOutput'
import { emptyState } from './state'
import type { ModelBinding, ModelProfile, ModelProfilesPort } from '../modelProfiles/types'
import type { AgentRow } from '../agents/view'

const NOW = '2026-12-13T00:00:00.000Z'
const OPENCODE = 'ext_0000c0de'
const AGY = 'ext_0000a9a9'

const profileOf = (over: Partial<ModelProfile> = {}): ModelProfile => ({
  id: 'mp_0123456789ab',
  revision: 2,
  name: 'GPT OSS',
  agentProviderId: 'opencode',
  modelProviderId: 'ollama',
  modelId: 'gpt-oss:20b',
  runtimeId: 'local',
  authKind: 'local-no-auth',
  endpoint: { baseUrl: 'http://127.0.0.1:11434' },
  billingKind: 'local',
  allowInCollaboration: true,
  status: 'active',
  createdAt: NOW,
  updatedAt: NOW,
  ...over
})
const GPT = profileOf()
const PRIVATE = profileOf({ id: 'mp_aaaaaaaaaaaa', name: 'Private', allowInCollaboration: false })
const OLD = profileOf({ id: 'mp_bbbbbbbbbbbb', name: 'Old', status: 'archived', archivedAt: NOW })
const BINDING: ModelBinding = {
  profileId: GPT.id,
  revision: 2,
  name: 'GPT OSS',
  modelProviderId: 'ollama',
  modelId: 'gpt-oss:20b',
  baseUrl: 'http://127.0.0.1:11434',
  runtimeId: 'local',
  billingKind: 'local',
  authKind: 'local-no-auth'
}

const termRow = (over: Partial<HostSession> = {}): HostSession => ({
  id: 'agt_0123456789ab',
  kind: 'terminal',
  title: null,
  accountId: null,
  cwd: 'D:/p',
  alive: true,
  state: 'unknown',
  agent: { id: 'opencode', instanceId: OPENCODE, name: 'OpenCode', adapter: 'pty' },
  ...over
})
const chatRow = (over: Partial<HostSession> = {}): HostSession => ({
  id: 'acp_0123456789ab',
  kind: 'chat',
  title: null,
  accountId: null,
  cwd: 'D:/p',
  alive: true,
  state: 'unknown',
  agent: { id: 'opencode', instanceId: OPENCODE, name: 'OpenCode', adapter: 'acp' },
  lifecycle: 'ready',
  ...over
})

/** `agents list` as the Host answers it: an OpenCode and an Antigravity registration. */
const ROWS = [
  { agentId: 'opencode', instances: [{ kind: 'external', id: OPENCODE, name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' }] },
  { agentId: 'google-antigravity', instances: [{ kind: 'external', id: AGY, name: 'Google Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' }] }
] as unknown as AgentRow[]

function makeDeps(o: { profiles?: ModelProfile[]; port?: false; terminal?: HostSession; chat?: HostSession } = {}) {
  const box = { state: emptyState() }
  const terminals = { create: vi.fn(async (_o: AgentTerminalCreate, _c: { callerBoxed: boolean }) => o.terminal ?? termRow()), list: vi.fn(() => [o.terminal ?? termRow()]) }
  const chat = o.chat ?? chatRow()
  const acp = {
    rows: vi.fn(() => [chat]),
    has: vi.fn((id: string) => id === chat.id),
    record: vi.fn(() => ({})),
    create: vi.fn(async () => chat),
    send: vi.fn(async () => ({ sent: true as const })),
    turnOf: vi.fn(() => undefined),
    chatTurns: vi.fn(async () => []),
    gate: { prompts: vi.fn(() => []), open: vi.fn(() => []), answer: vi.fn(() => ({ answered: true as const })) }
  }
  const read = vi.fn(async () => ({ version: 1 as const, profiles: o.profiles ?? [GPT, PRIVATE, OLD], allowedEndpoints: [] }))
  const port: ModelProfilesPort = { read, check: vi.fn(async () => ({ ok: true as const })) }
  const deps = {
    getState: () => box.state,
    setState: async (next: typeof box.state) => {
      box.state = next
    },
    listAccounts: () => [{ id: 'acc_c', label: 'C', provider: 'claude' as const }],
    now: () => NOW,
    listSessions: async () => [o.terminal ?? termRow()],
    readSession: async () => ({ cols: 80, rows: 24, screen: ['$'], scrollback: [] }),
    sendSession: vi.fn(async () => {}),
    readChat: vi.fn(async () => []),
    chatSend: vi.fn(async () => ({ sent: true as const })),
    createSession: vi.fn(async () => termRow()),
    agents: { command: vi.fn(async () => ({ status: 200, body: ROWS })) },
    acpSessions: acp,
    agentTerminals: terminals,
    ...(o.port === false ? {} : { modelProfiles: port })
  } as unknown as OrchServerDeps
  return { deps, terminals, acp, read }
}

const shell = { sessionId: '', role: 'cli' as const }
const agent = { sessionId: 'sess_agent', role: 'cli' as const }
const body = (r: { body: unknown }): Record<string, unknown> => r.body as Record<string, unknown>

describe('sessions create --model-profile', () => {
  it('hands the profile to the manager by its id, for a terminal and a chat, by id or by name', async () => {
    const { deps, terminals, acp } = makeDeps()
    expect((await handleCommand(deps, shell, 'sessions-create', { agent: OPENCODE, kind: 'terminal', cwd: 'D:/p', modelProfile: GPT.id })).status).toBe(200)
    expect(terminals.create).toHaveBeenCalledWith(expect.objectContaining({ agentId: OPENCODE, modelProfile: GPT.id }), { callerBoxed: false })
    expect((await handleCommand(deps, shell, 'sessions-create', { agent: OPENCODE, cwd: 'D:/p', modelProfile: 'gpt oss' })).status).toBe(200)
    expect(acp.create).toHaveBeenCalledWith(expect.objectContaining({ agentId: OPENCODE, modelProfile: GPT.id }), { callerBoxed: false })
  })

  it('names no profile to the manager when none is given', async () => {
    const { deps, terminals, read } = makeDeps()
    await handleCommand(deps, shell, 'sessions-create', { agent: OPENCODE, kind: 'terminal', cwd: 'D:/p' })
    expect(terminals.create.mock.calls[0][0]).not.toHaveProperty('modelProfile')
    expect(read).not.toHaveBeenCalled()
  })

  it('is a 400 on an account session, and with no value', async () => {
    const { deps, terminals } = makeDeps()
    const r = await handleCommand(deps, shell, 'sessions-create', { account: 'acc_c', cwd: 'D:/p', modelProfile: GPT.id })
    expect(r.status).toBe(400)
    expect(String(body(r).error)).toContain('--model-profile')
    expect(deps.createSession).not.toHaveBeenCalled()
    for (const v of ['', true, 5]) expect((await handleCommand(deps, shell, 'sessions-create', { agent: OPENCODE, cwd: 'D:/p', modelProfile: v })).status, String(v)).toBe(400)
    expect(terminals.create).not.toHaveBeenCalled()
  })

  it('is MODEL_PROFILE_UNSUPPORTED (runtime) from a remote controller: this Host serves another computer', async () => {
    const { deps, acp } = makeDeps()
    const remote = { sessionId: '', role: 'controller' as const, principal: { clientId: 'cli_ab12', name: 'laptop', permission: 'full-control', kind: 'person' } as never }
    const r = await handleCommand(deps, remote, 'sessions-create', { agent: OPENCODE, cwd: 'D:/p', modelProfile: GPT.id })
    expect(r.status).toBe(400)
    expect(body(r)).toMatchObject({ code: 'MODEL_PROFILE_UNSUPPORTED', reason: 'runtime' })
    expect(acp.create).not.toHaveBeenCalled()
  })

  it('is MODEL_PROFILE_UNKNOWN (404) for a profile nobody made and on a caller with no store, ARCHIVED (409) for an archived one', async () => {
    const { deps, acp } = makeDeps()
    const unknown = await handleCommand(deps, shell, 'sessions-create', { agent: OPENCODE, cwd: 'D:/p', modelProfile: 'mp_000000000000' })
    expect(unknown.status).toBe(404)
    expect(body(unknown).code).toBe('MODEL_PROFILE_UNKNOWN')
    const archived = await handleCommand(deps, shell, 'sessions-create', { agent: OPENCODE, cwd: 'D:/p', modelProfile: 'old' })
    expect(archived.status).toBe(409)
    expect(body(archived).code).toBe('MODEL_PROFILE_ARCHIVED')
    const none = makeDeps({ port: false })
    const r = await handleCommand(none.deps, shell, 'sessions-create', { agent: OPENCODE, cwd: 'D:/p', modelProfile: GPT.id })
    expect(r.status).toBe(404)
    expect(body(r).code).toBe('MODEL_PROFILE_UNKNOWN')
    expect([...acp.create.mock.calls, ...none.acp.create.mock.calls]).toEqual([])
  })

  it('is MODEL_PROFILE_UNSUPPORTED (agent) for a registration that is not OpenCode', async () => {
    const { deps, terminals } = makeDeps()
    const r = await handleCommand(deps, shell, 'sessions-create', { agent: AGY, kind: 'terminal', cwd: 'D:/p', modelProfile: GPT.id })
    expect(r.status).toBe(400)
    expect(body(r)).toMatchObject({ code: 'MODEL_PROFILE_UNSUPPORTED', reason: 'agent' })
    expect(terminals.create).not.toHaveBeenCalled()
  })

  it('is MODEL_PROFILE_NOT_ALLOWED (403) when an agent names a profile not allowed in collaboration; a person may', async () => {
    const { deps, terminals } = makeDeps()
    const r = await handleCommand(deps, agent, 'sessions-create', { agent: OPENCODE, kind: 'terminal', cwd: 'D:/p', modelProfile: PRIVATE.name })
    expect(r.status).toBe(403)
    expect(body(r).code).toBe('MODEL_PROFILE_NOT_ALLOWED')
    expect(terminals.create).not.toHaveBeenCalled()
    expect((await handleCommand(deps, agent, 'sessions-create', { agent: OPENCODE, kind: 'terminal', cwd: 'D:/p', modelProfile: GPT.id })).status).toBe(200)
    expect((await handleCommand(deps, shell, 'sessions-create', { agent: OPENCODE, kind: 'terminal', cwd: 'D:/p', modelProfile: PRIVATE.id })).status).toBe(200)
  })

  it('collabProfileRefusal refuses only an agent naming a profile not allowed in collaboration', () => {
    expect(collabProfileRefusal(agent, PRIVATE, true)).toMatchObject({ status: 403, body: { code: 'MODEL_PROFILE_NOT_ALLOWED' } })
    expect(collabProfileRefusal(agent, PRIVATE, false)).toBeNull()
    expect(collabProfileRefusal(agent, GPT, true)).toBeNull()
    expect(collabProfileRefusal(shell, PRIVATE, true)).toBeNull()
    expect(collabProfileRefusal({ sessionId: '', role: 'plugin' }, PRIVATE, true)).toMatchObject({ status: 403 })
  })

  it("answers the managers' refusals with their status, code and reason", async () => {
    const coded = (code: string, extra: Record<string, unknown> = {}): Error => Object.assign(new Error(`refused: ${code}`), { code, ...extra })
    const cases: Array<[Error, number, Record<string, unknown>]> = [
      [coded('MODEL_PROFILE_UNKNOWN'), 404, { code: 'MODEL_PROFILE_UNKNOWN' }],
      [coded('MODEL_PROFILE_ARCHIVED'), 409, { code: 'MODEL_PROFILE_ARCHIVED' }],
      [coded('MODEL_PROFILE_UNSUPPORTED', { reason: 'agent' }), 400, { code: 'MODEL_PROFILE_UNSUPPORTED', reason: 'agent' }],
      [coded('MODEL_PROFILE_CHECK_FAILED', { reason: 'model-missing' }), 424, { code: 'MODEL_PROFILE_CHECK_FAILED', reason: 'model-missing' }],
      [coded('MODEL_PROFILE_NOT_ALLOWED'), 403, { code: 'MODEL_PROFILE_NOT_ALLOWED' }],
      // Ruling 29: a chat reopened on its profile whose agent did not take the profile's model
      [coded('MODEL_PROFILE_NOT_SELECTABLE', { reason: 'model-not-offered' }), 424, { code: 'MODEL_PROFILE_NOT_SELECTABLE', reason: 'model-not-offered' }]
    ]
    for (const [e, status, expected] of cases) {
      for (const refusal of [agentTerminalStartRefusal, acpStartRefusal]) {
        const r = refusal(e)
        expect(r.status, String(expected.code)).toBe(status)
        expect(r.body).toEqual({ error: e.message, ...expected })
      }
    }
    // Through the command, as the manager threw it
    const { deps, terminals } = makeDeps()
    terminals.create.mockRejectedValueOnce(coded('MODEL_PROFILE_CHECK_FAILED', { reason: 'unreachable' }))
    const r = await handleCommand(deps, shell, 'sessions-create', { agent: OPENCODE, kind: 'terminal', cwd: 'D:/p', modelProfile: GPT.id })
    expect(r).toEqual({ status: 424, body: { error: 'refused: MODEL_PROFILE_CHECK_FAILED', code: 'MODEL_PROFILE_CHECK_FAILED', reason: 'unreachable' } })
  })
})

describe('sessions read of a session on a model profile', () => {
  it('names the model of a terminal and of a chat that has one, and of no other', async () => {
    const term = makeDeps({ terminal: termRow({ model: BINDING }) })
    const t = await handleCommand(term.deps, shell, 'sessions-read', { id: 'agt_0123456789ab' })
    expect(body(t)).toMatchObject({ id: 'agt_0123456789ab', kind: 'terminal', model: BINDING, screen: ['$'] })
    const chat = makeDeps({ chat: chatRow({ model: BINDING }) })
    const c = await handleCommand(chat.deps, shell, 'sessions-read', { id: 'acp_0123456789ab' })
    expect(body(c)).toMatchObject({ id: 'acp_0123456789ab', kind: 'chat', model: BINDING })
    const plain = makeDeps()
    expect(body(await handleCommand(plain.deps, shell, 'sessions-read', { id: 'agt_0123456789ab' }))).not.toHaveProperty('model')
    expect(body(await handleCommand(plain.deps, shell, 'sessions-read', { id: 'acp_0123456789ab' }))).not.toHaveProperty('model')
  })
})

// Task 9 (design 3.9): `sessions read` of an OpenCode session carries its usage by model: a terminal's read fresh from
// OpenCode's store by its manager, a chat's from its record. Never in `sessions list` rows: each would copy the database.
describe('sessions read carries usage by model', () => {
  const TOTALS = [{ agentId: OPENCODE, modelProviderId: 'ollama', modelId: 'gpt-oss:20b', modelProfileId: GPT.id, runtimeId: 'local', billingKind: 'local', attempts: 2, tokens: { input: 10, output: 2 } }]

  it('a terminal’s from its manager, asked fresh; a chat’s from its record; and the list rows carry none', async () => {
    const term = makeDeps({ terminal: termRow({ model: BINDING }) })
    const modelUsageOf = vi.fn(async () => ({ totals: TOTALS, last: { modelProviderId: 'ollama', modelId: 'gpt-oss:20b' } }))
    Object.assign(term.terminals, { modelUsageOf })
    expect(body(await handleCommand(term.deps, shell, 'sessions-read', { id: 'agt_0123456789ab' }))).toMatchObject({ kind: 'terminal', model: BINDING, modelUsage: TOTALS })
    expect(modelUsageOf).toHaveBeenCalledWith('agt_0123456789ab', { fresh: true })
    const chat = makeDeps({ chat: chatRow({ model: BINDING }) })
    chat.acp.record.mockReturnValue({ usage: TOTALS } as never)
    expect(body(await handleCommand(chat.deps, shell, 'sessions-read', { id: 'acp_0123456789ab' }))).toMatchObject({ kind: 'chat', model: BINDING, modelUsage: TOTALS })
    const listed = (await handleCommand(term.deps, shell, 'sessions-list', { acp: true })).body as Record<string, unknown>[]
    for (const r of listed) expect(r).not.toHaveProperty('modelUsage')
  })

  it('leaves it out when there is none: no rows, a store it could not read, a record with none', async () => {
    const term = makeDeps()
    for (const answer of [null, { totals: [], last: null }]) {
      Object.assign(term.terminals, { modelUsageOf: vi.fn(async () => answer) })
      expect(body(await handleCommand(term.deps, shell, 'sessions-read', { id: 'agt_0123456789ab' }))).not.toHaveProperty('modelUsage')
    }
    Object.assign(term.terminals, { modelUsageOf: vi.fn(async () => Promise.reject(new Error('disk gone'))) })
    const r = await handleCommand(term.deps, shell, 'sessions-read', { id: 'agt_0123456789ab' })
    expect(r.status).toBe(200)
    expect(body(r)).not.toHaveProperty('modelUsage')
    const chat = makeDeps()
    expect(body(await handleCommand(chat.deps, shell, 'sessions-read', { id: 'acp_0123456789ab' }))).not.toHaveProperty('modelUsage')
  })
})

// Task 7 (design 3.5): a session reopened on a conversation whose model profile changed is refused MODEL_PROFILE_CHANGED
// with what changed; the app resends a person's acceptance as `acceptModelChange`. An agent may not accept it for them.
describe('acceptModelChange', () => {
  const CONV = 'ses_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3'
  const onConversation = { agent: OPENCODE, cwd: 'D:/p', conversation: CONV, conversationStore: 'opencode-v2' }
  const details = { change: { kind: 'changed', name: 'GPT OSS', from: { modelId: 'gpt-oss:20b', baseUrl: 'http://127.0.0.1:11434' }, to: { modelId: 'qwen3:4b', baseUrl: 'http://127.0.0.1:11434' } }, terminalKeepsLast: true }
  const changed = (): Error => Object.assign(new Error('model profile GPT OSS changed since this conversation started'), { code: 'MODEL_PROFILE_CHANGED', details })

  it('hands a start on a past conversation the acceptance, for a terminal and a chat', async () => {
    const { deps, terminals, acp } = makeDeps()
    expect((await handleCommand(deps, shell, 'sessions-create', { ...onConversation, kind: 'terminal', acceptModelChange: true })).status).toBe(200)
    expect(terminals.create).toHaveBeenCalledWith(expect.objectContaining({ conversation: { id: CONV, store: 'opencode-v2' }, acceptModelChange: true }), { callerBoxed: false })
    expect((await handleCommand(deps, shell, 'sessions-create', { ...onConversation, acceptModelChange: true })).status).toBe(200)
    expect(acp.create).toHaveBeenCalledWith(expect.objectContaining({ conversation: { id: CONV, store: 'opencode-v2' }, acceptModelChange: true }), { callerBoxed: false })
    // Not asked, none is handed on
    await handleCommand(deps, shell, 'sessions-create', { ...onConversation, kind: 'terminal' })
    expect(terminals.create.mock.calls.at(-1)?.[0]).not.toHaveProperty('acceptModelChange')
  })

  it('is a 403 from an agent, and a 400 for a value that is not true or false or a start on no past conversation', async () => {
    const { deps, terminals, acp } = makeDeps()
    for (const from of [agent, { sessionId: '', role: 'plugin' as const }]) {
      const r = await handleCommand(deps, from, 'sessions-create', { ...onConversation, kind: 'terminal', acceptModelChange: true })
      expect(r.status, from.role).toBe(403)
      expect(String(body(r).error)).toContain('person')
    }
    expect((await handleCommand(deps, shell, 'sessions-create', { ...onConversation, acceptModelChange: 'yes' })).status).toBe(400)
    const none = await handleCommand(deps, shell, 'sessions-create', { agent: OPENCODE, cwd: 'D:/p', acceptModelChange: true })
    expect(none.status).toBe(400)
    expect(String(body(none).error)).toContain('conversation')
    expect([...terminals.create.mock.calls, ...acp.create.mock.calls]).toEqual([])
  })

  it('answers MODEL_PROFILE_CHANGED as a 409 with its details, for a terminal and a chat, and the CLI envelope carries them', async () => {
    for (const refusal of [agentTerminalStartRefusal, acpStartRefusal]) expect(refusal(changed())).toEqual({ status: 409, body: { error: changed().message, code: 'MODEL_PROFILE_CHANGED', details } })
    const { deps, terminals, acp } = makeDeps()
    terminals.create.mockRejectedValueOnce(changed())
    const t = await handleCommand(deps, shell, 'sessions-create', { ...onConversation, kind: 'terminal' })
    expect(t).toEqual({ status: 409, body: { error: changed().message, code: 'MODEL_PROFILE_CHANGED', details } })
    acp.create.mockRejectedValueOnce(changed())
    const c = await handleCommand(deps, shell, 'sessions-create', onConversation)
    expect(c).toEqual({ status: 409, body: { error: changed().message, code: 'MODEL_PROFILE_CHANGED', details } })
    expect(refusalDetailsOf(c.body)).toEqual({ code: 'MODEL_PROFILE_CHANGED', details })
  })

  it('is `sessions resume --accept-model-change` on the command line, a switch', () => {
    expect(parseArgs(['sessions', 'resume', '--id', 'agt_0123456789ab', '--accept-model-change'])).toMatchObject({ cmd: 'sessions-resume', args: { id: 'agt_0123456789ab', acceptModelChange: true } })
    expect(unknownFlagError('sessions-resume', ['--id', 'agt_0123456789ab', '--accept-model-change'])).toBeNull()
    // A start takes no such flag: the app's conversation starts carry it, and the command line starts none
    expect(unknownFlagError('sessions-create', ['--agent', OPENCODE, '--cwd', '.', '--accept-model-change'])).not.toBeNull()
  })
})
