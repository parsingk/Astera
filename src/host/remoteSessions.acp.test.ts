// An ACP agent session through the Host's own session reads and changes (S5 Task 9): `sessions-cancel` and
// `sessions-option` are changes answered here and nowhere else; `sessions-stop`, `sessions-answer`,
// `sessions-conversation` and `sessions-facts` answer an `acp_` id from the session manager and its permission gate.
// An agent controller reaches only the ACP sessions it created (ADR-UA-11, preflight finding 33). The manager is a stub
// here; its own behaviour is acpSessions.test.ts's.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHostOrch } from './orch'
import { PtyRegistry, type RegistryPty } from './registry'
import { ProcRegistry, type RegistryProc } from './procRegistry'
import { registrySessions } from './sessions'
import { createRemoteSessions, REMOTE_SESSION_CHANGES } from './remoteSessions'
import { emptyState } from '../core/orchestration/state'
import type { HostSession } from '../core/orchestration/command'
import type { ControllerPrincipal, OrchCaller } from '../core/host/orchProtocol'
import type { AcpConfigOption } from '../core/acp/connection'
import { BindingRefused, UNSUPPORTED_RESUME } from './acpResume'

const NOW = '2026-12-10T00:00:00.000Z'
const ACP = 'acp_0123456789ab'
const THEIRS = 'acp_ba9876543210'
const RESTARTED = 'acp_fedcba987654'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-remote-acp-'))
  await fs.writeFile(path.join(dir, 'orchestration.json'), JSON.stringify(emptyState()), 'utf8')
})
afterEach(async () => fs.rm(dir, { recursive: true, force: true }))

const options: AcpConfigOption[] = [
  { id: 'mode', name: 'Mode', type: 'select', currentValue: 'ask', options: [{ value: 'ask', name: 'Ask' }, { value: 'code', name: 'Code' }] },
  { id: 'think', name: 'Think', type: 'boolean', currentValue: false }
]
const row = (id: string): HostSession => ({
  id,
  kind: 'chat',
  title: 'gem',
  accountId: null,
  cwd: 'D:/repo',
  alive: true,
  state: 'waiting',
  agent: { id: 'gemini', instanceId: 'ext_0000abcd', name: 'Gemini', adapter: 'acp' },
  lifecycle: 'ready',
  sources: { status: 'chat', prompt: 'chat', usage: 'none', conversation: 'chat' }
})
const card = { id: 'perm_1', kind: 'approval' as const, about: { tool: 'Bash', lines: ['npm test'] }, decisions: ['accept', 'decline'] as ('accept' | 'decline')[] }

const stubManager = (o: { stopVia?: 'session/close' | 'kill' | 'already-closed' } = {}) => {
  const createdBy: Record<string, string> = { [ACP]: 'controller:c1', [THEIRS]: 'controller:c2' }
  return {
    rows: () => [row(ACP), row(THEIRS)],
    has: (id: string) => id === ACP || id === THEIRS,
    record: (id: string) => (id === ACP || id === THEIRS ? { createdBy: createdBy[id], configOptions: options } : undefined),
    facts: (id: string) => (id === ACP || id === THEIRS ? { lifecycle: 'ready' as const, uncertain: false, agentName: 'Gemini', resume: false, load: true, trimmed: false, incomplete: false, prompt: { image: true, embeddedContext: false }, configOptions: options, commandsRev: 1 } : undefined),
    commands: (id: string) => (id === ACP || id === THEIRS ? [{ name: 'init', description: 'OPENAI_API_KEY: sk-abc123 set up', hint: 'a path' }, { name: 'help', description: 'h' }] : undefined),
    turnOf: () => ({ alive: true, status: 'waiting' as const, error: null, prompt: null }),
    conversation: vi.fn(async () => ({ turns: [{ role: 'assistant' as const, text: 'done' }] as never[], from: 0, more: false, available: true as const, version: 'v1' })),
    cancel: vi.fn(async () => ({ outcome: 'confirmed' as const })),
    stop: vi.fn(async () => ({ via: o.stopVia ?? ('session/close' as const) })),
    setOption: vi.fn(async () => options),
    resume: vi.fn(async (id: string): Promise<HostSession> => row(id)),
    gate: {
      open: vi.fn(() => [card]),
      answer: vi.fn(() => ({ answered: true as const }))
    }
  }
}

const rig = (o: { stopVia?: 'session/close' | 'kill' | 'already-closed'; sandboxed?: string } = {}) => {
  const killed: string[] = []
  const pty = { pid: 1, onData: () => {}, onExit: () => {}, write: () => {}, resize: () => {}, kill: () => void killed.push('pty-1'), pause: () => {}, resume: () => {} }
  const ptys = new PtyRegistry({ spawn: () => pty as unknown as RegistryPty, log: () => {}, bootId: 'b' })
  const procs = new ProcRegistry({ spawn: () => ({ pid: 2, onData: () => {}, onExit: () => {}, write: () => {}, kill: () => {} }) as unknown as RegistryProc, log: () => {} })
  ptys.open({ id: 'pty-1', file: 'claude', args: [], opts: { cwd: 'D:/repo', cols: 80, rows: 24, env: {} }, meta: { kind: 'session', id: 'ses-1', restore: { accountId: 'acc1', cwd: 'D:/repo', title: 'repo' } } })
  const sessions = registrySessions({ ptys, procs, hookEventsDir: path.join(dir, 'hooks'), accounts: async () => [] })
  const acp = stubManager(o)
  const remote = createRemoteSessions({
    ptys,
    procs,
    sessions,
    holdersOf: () => [],
    hasApp: () => false,
    askApp: async () => ({}),
    statusLinePayload: async () => null,
    accounts: async () => [],
    chats: null,
    acp
  })
  const orch = createHostOrch({
    profileDir: dir,
    version: '9.9.9',
    now: () => NOW,
    hostStartedAt: () => NOW,
    runningSessions: () => 1,
    aliveSessionIds: () => new Set(['ses-1']),
    act: async () => ({}),
    hasApp: () => false,
    onState: () => {},
    log: () => {},
    sessions: { ...sessions, sendChat: async () => {}, serial: (_id, run) => run() },
    remoteSessions: remote,
    ...(o.sandboxed !== undefined ? { sessionSandboxed: (id: string) => id === o.sandboxed } : {})
  })
  const controller = (clientId: string, kind: ControllerPrincipal['kind']): OrchCaller =>
    ({ role: 'controller', principal: { clientId, name: 'laptop', permission: 'full-control', kind, surface: 'desktop' }, toOthers: () => {} }) as OrchCaller
  const cli = { role: 'cli', toOthers: () => {} } as unknown as OrchCaller
  const call = (cmd: string, args: Record<string, unknown>, from: OrchCaller, sessionId = '') => orch.call({ cmd, args, sessionId, from })
  return { acp, remote, killed, call, controller, cli }
}

const error = (r: { body: unknown }): string => (r.body as { error: string }).error

describe('the model of an agent session (mobile model design)', () => {
  const select = (id: string, category: string, currentValue: string, values: string[]): AcpConfigOption => ({ id, name: id, category, type: 'select', currentValue, options: values.map((value) => ({ value, name: value.toUpperCase() })) })
  const offering = () => {
    const h = rig()
    let now = [select('mode', 'mode', 'ask', ['ask', 'yolo']), select('m', 'model', 'a', ['a', 'b']), select('t', 'thought_level', 'high', ['low', 'high'])]
    h.acp.record = (id: string) => (id === ACP || id === THEIRS ? { createdBy: id === ACP ? 'controller:c1' : 'controller:c2', configOptions: now } : undefined)
    h.acp.setOption.mockImplementation((async (_id: string, option: string, value: string) => (now = now.map((o) => (o.id === option ? { ...o, currentValue: value } : o)))) as never)
    return h
  }
  const pick = (h: ReturnType<typeof rig>, args: Record<string, unknown>, marked: () => void = () => {}) => h.remote.change('sessions-model', { id: ACP, ...args }, marked)!

  it('is what it offers under its model and thinking options', async () => {
    const h = offering()
    expect(await h.remote.read('sessions-models', { id: ACP })).toEqual({
      status: 200,
      body: { model: 'a', effort: 'high', models: [{ id: 'a', name: 'A', efforts: ['low', 'high'] }, { id: 'b', name: 'B' }] }
    })
  })
  it('is picked by setting those options, only the ones that change', async () => {
    const h = offering()
    let marks = 0
    expect(await pick(h, { model: 'b' }, () => void marks++)).toMatchObject({ status: 200, body: { model: 'b' } })
    expect(h.acp.setOption.mock.calls).toEqual([[ACP, 'm', 'b']])
    expect(await pick(h, { model: 'b', effort: 'low' }, () => void marks++)).toMatchObject({ status: 200, body: { model: 'b', effort: 'low' } })
    expect(h.acp.setOption.mock.calls.slice(1)).toEqual([[ACP, 't', 'low']])
    expect(marks).toBe(2)
  })
  // It says how much the agent asks a person, which no phone turns off
  it('an agent’s mode is not a model', async () => {
    const h = offering()
    expect((await pick(h, { model: 'yolo' })).status).toBe(400)
    expect((await pick(h, { model: 'a', effort: 'yolo' })).status).toBe(400)
    const none = rig()
    expect(await none.remote.read('sessions-models', { id: ACP })).toEqual({ status: 200, body: { model: null, effort: null, models: [] } })
    expect((await pick(none, { model: 'code' })).status).toBe(400)
    expect([h.acp.setOption, none.acp.setOption].map((f) => f.mock.calls.length)).toEqual([0, 0])
  })
  it('an effort goes with the model it is on, whose efforts are known', async () => {
    const h = offering()
    expect((await pick(h, { model: 'b', effort: 'low' })).status).toBe(400)
    expect(h.acp.setOption).not.toHaveBeenCalled()
  })
  it('while the agent works it is 409, and an agent reaches only the sessions it started', async () => {
    const h = offering()
    h.acp.setOption.mockImplementation((async () => Promise.reject(Object.assign(new Error('a turn runs'), { code: 'BUSY' }))) as never)
    expect(await pick(h, { model: 'b' })).toMatchObject({ status: 409, body: { code: 'BUSY' } })
    const caller = { rule: { sessionId: '', role: 'controller' as const, principal: h.controller('c1', 'agent').principal }, boxed: false }
    expect((await h.remote.change('sessions-model', { id: THEIRS, model: 'b' }, () => {}, undefined, undefined, caller as never))!.status).toBe(403)
    expect((await h.remote.change('sessions-model', { id: ACP, model: 'b' }, () => {}, undefined, undefined, { ...caller, boxed: true } as never))!.status).toBe(403)
  })
})

describe('ACP sessions through remoteSessions (S5 Task 9)', () => {
  it('sessions-cancel and sessions-option answer through change(), never the resize branch', async () => {
    expect(REMOTE_SESSION_CHANGES.has('sessions-cancel')).toBe(true)
    expect(REMOTE_SESSION_CHANGES.has('sessions-option')).toBe(true)
    const h = rig()
    let marks = 0
    const marked = () => void (marks += 1)
    expect(await h.remote.change('sessions-cancel', { id: ACP }, marked)).toEqual({ status: 200, body: { outcome: 'confirmed' } })
    expect(h.acp.cancel).toHaveBeenCalledWith(ACP)
    expect(marks).toBe(1)
    expect(await h.remote.change('sessions-option', { id: ACP, config: 'mode', value: 'code' }, marked)).toEqual({ status: 200, body: { configOptions: options } })
    expect(h.acp.setOption).toHaveBeenLastCalledWith(ACP, 'mode', 'code')
    // A boolean option takes true or false as the CLI types them
    await h.remote.change('sessions-option', { id: ACP, config: 'think', value: 'true' }, marked)
    expect(h.acp.setOption).toHaveBeenLastCalledWith(ACP, 'think', true)
    expect(marks).toBe(3)
    // What is missing or not an agent session is said as such, never as a resize
    for (const [cmd, args] of [
      ['sessions-option', { id: ACP, value: 'code' }],
      ['sessions-option', { id: ACP, config: 'mode' }],
      ['sessions-cancel', { id: 'ses-1' }],
      ['sessions-option', { id: 'ses-1', config: 'mode', value: 'code' }]
    ] as const) {
      const r = (await h.remote.change(cmd, args, marked))!
      expect(r.status, cmd).toBe(400)
      expect(error(r), cmd).not.toMatch(/cols|resize/)
    }
    expect(marks).toBe(3)
    // And through the Host's command entry, from a person's controller
    expect((await h.call('sessions-cancel', { id: ACP }, h.controller('c1', 'person'))).status).toBe(200)
  })

  it('an option the agent does not offer is 400 naming what it offers; a session that is not ready is 409', async () => {
    const h = rig()
    h.acp.setOption.mockRejectedValueOnce(new RangeError('no config option speed'))
    const r = (await h.remote.change('sessions-option', { id: ACP, config: 'speed', value: 'x' }, () => {}))!
    expect(r.status).toBe(400)
    expect(error(r)).toContain('no config option speed')
    expect(error(r)).toContain('mode')
    h.acp.setOption.mockRejectedValueOnce(Object.assign(new Error(`session ${ACP} is running: an option is set only when it is ready`), { code: 'BUSY' }))
    const busy = (await h.remote.change('sessions-option', { id: ACP, config: 'mode', value: 'code' }, () => {}))!
    expect(busy.status).toBe(409)
    // The app tells a session that is not ready from the agent's own refusal by this code
    expect(busy.body).toMatchObject({ code: 'BUSY' })
    h.acp.setOption.mockRejectedValueOnce(new Error('the agent refused'))
    const refused = (await h.remote.change('sessions-option', { id: ACP, config: 'mode', value: 'code' }, () => {}))!
    expect(refused.status).toBe(409)
    expect((refused.body as { code?: string }).code).toBeUndefined()
  })

  it('the sessions-option reply carries the agent\'s option text redacted, as the facts read does', async () => {
    const h = rig()
    const secret = [{ id: 'model', name: 'Model OPENAI_API_KEY: sk-abc123', category: 'model', type: 'select' as const, currentValue: 'OPENAI_API_KEY: sk-abc123', options: [{ value: 'OPENAI_API_KEY: sk-abc123', name: 'OPENAI_API_KEY: sk-abc123' }] }]
    h.acp.setOption.mockResolvedValueOnce(secret as never)
    const r = (await h.remote.change('sessions-option', { id: ACP, config: 'model', value: 'x' }, () => {}))!
    expect(r.status).toBe(200)
    expect(JSON.stringify(r.body)).not.toContain('sk-abc123')
  })

  it('sessions-stop of an ACP id stops it; of another id from a CLI caller is 400', async () => {
    const h = rig()
    const stopped = await h.call('sessions-stop', { id: ACP }, h.cli)
    expect(stopped).toMatchObject({ status: 200, body: { stopped: true, via: 'session/close' } })
    expect(h.acp.stop).toHaveBeenCalledWith(ACP)
    const other = await h.call('sessions-stop', { id: 'ses-1' }, h.cli)
    expect(other).toMatchObject({ status: 400, body: { error: 'sessions stop ends an agent session started with --agent; end a terminal or chat session in the app' } })
    expect(h.killed).toEqual([])
    // A controller still stops a terminal session, as before
    expect((await h.call('sessions-stop', { id: 'ses-1' }, h.controller('c1', 'person'))).status).toBe(200)
    expect(h.killed).toEqual(['pty-1'])
    // One already closed has ended
    const closed = rig({ stopVia: 'already-closed' })
    expect((await closed.call('sessions-stop', { id: ACP }, closed.cli)).status).toBe(409)
  })

  // S5 Task 11 fix round 1 (nit 8): the model is the agent's own text, and passes the redaction every agent text does
  it('redacts the model an ACP session’s facts report', async () => {
    const h = rig()
    h.acp.record = (id: string) =>
      id === ACP ? { createdBy: 'controller:c1', configOptions: [{ id: 'model', name: 'Model', type: 'select', category: 'model', currentValue: 'OPENAI_API_KEY: sk-abc', options: [] }] as never } : undefined
    const facts = await h.remote.read('sessions-facts', { id: ACP })
    expect((facts?.body as { model: unknown }).model).toBe('OPENAI_API_KEY: [redacted]')
  })

  // Model profiles Task 9 (design 3.6, 3.9): an OpenCode chat's facts carry what its record kept of each turn's usage, by
  // model, and the model it runs now, its model option split at the first '/'. Another agent's chat carries neither.
  it("an OpenCode chat's facts carry its usage by model and the model it runs now; another agent's chat neither", async () => {
    const h = rig()
    const usage = [{ agentId: 'ext_0000abcd', modelProviderId: 'ollama', modelId: 'gpt-oss:20b', modelProfileId: 'mp_0123456789ab', runtimeId: 'local', billingKind: 'local', attempts: 1, tokens: { input: 3 } }]
    const model = [{ id: 'model', name: 'Model', type: 'select', category: 'model', currentValue: 'ollama/qwen3:4b', options: [] }] as never
    const opencode = (id: string): HostSession => ({ ...row(id), agent: { id: 'opencode', instanceId: 'ext_0000abcd', name: 'OpenCode', adapter: 'acp' } })
    h.acp.record = ((id: string) => (id === ACP || id === THEIRS ? { createdBy: 'controller:c1', configOptions: model, usage } : undefined)) as never
    // Gemini (the rig's rows): nothing new
    const gemini = (await h.remote.read('sessions-facts', { id: ACP }))?.body as Record<string, unknown>
    expect(gemini).not.toHaveProperty('modelUsage')
    expect(gemini).not.toHaveProperty('observedModel')
    h.acp.rows = () => [opencode(ACP), opencode(THEIRS)]
    const facts = (await h.remote.read('sessions-facts', { id: ACP }))?.body as Record<string, unknown>
    expect(facts.modelUsage).toEqual(usage)
    expect(facts.observedModel).toEqual({ modelProviderId: 'ollama', modelId: 'qwen3:4b' })
    // A record with no usage yet and no model option says neither
    h.acp.record = (id: string) => (id === ACP ? { createdBy: 'controller:c1', configOptions: [] } : undefined)
    const bare = (await h.remote.read('sessions-facts', { id: ACP }))?.body as Record<string, unknown>
    expect(bare).not.toHaveProperty('modelUsage')
    expect(bare).not.toHaveProperty('observedModel')
  })

  it('sessions-facts serves the options with the agent\'s text redacted', async () => {
    const h = rig()
    h.acp.record = (id: string) => (id === ACP ? { createdBy: 'controller:c1', configOptions: [] } : undefined)
    const secret = [{ id: 'model', name: 'Model OPENAI_API_KEY: sk-abc123', category: 'model', type: 'select' as const, currentValue: 'OPENAI_API_KEY: sk-abc123', options: [{ value: 'OPENAI_API_KEY: sk-abc123', name: 'OPENAI_API_KEY: sk-abc123' }] }]
    h.acp.facts = (id: string) => (id === ACP ? { ...(stubManager().facts(id) as object), configOptions: secret } : undefined) as never
    const body = (await h.remote.read('sessions-facts', { id: ACP }))?.body as { acp: { configOptions: AcpConfigOption[] } }
    const o = body.acp.configOptions[0]
    expect(o).toMatchObject({ id: 'model', category: 'model', type: 'select' })
    expect(JSON.stringify(body.acp.configOptions)).not.toContain('sk-abc123')
    expect(o.options).toHaveLength(1)
  })

  it('sessions-commands answers the session\'s redacted list', async () => {
    const h = rig()
    const r = await h.remote.read('sessions-commands', { id: ACP })
    expect(r?.status).toBe(200)
    const commands = (r?.body as { commands: Array<{ name: string; description: string; hint?: string }> }).commands
    expect(commands.map((c) => c.name)).toEqual(['init', 'help'])
    expect(commands[0].description).not.toContain('sk-abc123')
    expect(commands[0].hint).toBe('a path')
  })

  it('sessions-commands answers 404 for an unknown id', async () => {
    const h = rig()
    expect((await h.remote.read('sessions-commands', { id: 'acp_ffffffffffff' }))?.status).toBe(404)
    expect((await h.remote.read('sessions-commands', { id: 'ses-1' }))?.status).toBe(404)
  })

  it('sessions-conversation and sessions-facts of an ACP id answer from the manager, facts with acp', async () => {
    const h = rig()
    const conv = await h.remote.read('sessions-conversation', { id: ACP, before: 10 })
    expect(conv).toEqual({ status: 200, body: { turns: [{ role: 'assistant', text: 'done' }], from: 0, more: false, available: true, version: 'v1' } })
    expect(h.acp.conversation).toHaveBeenCalledWith(ACP, 10)
    const facts = await h.remote.read('sessions-facts', { id: ACP })
    expect(facts?.status).toBe(200)
    expect(facts?.body).toMatchObject({
      id: ACP,
      alive: true,
      status: 'waiting',
      prompt: 'permission',
      requests: [card],
      sources: { status: 'chat', conversation: 'chat' },
      acp: { lifecycle: 'ready', agentName: 'Gemini', load: true }
    })
    // A person's controller answers the card through the gate
    const answered = await h.call('sessions-answer', { id: ACP, request: 'perm_1', answer: { kind: 'approval', decision: 'accept' } }, h.controller('c1', 'person'))
    expect(answered).toMatchObject({ status: 200, body: { answered: true } })
    expect(h.acp.gate.answer).toHaveBeenCalledWith(ACP, 'perm_1', { kind: 'approval', decision: 'accept' }, 'person')
    // Remote verification design F4: a card that is not there says so by the app's word for it
    const gone = await h.call('sessions-answer', { id: ACP, request: 'perm_9', answer: { kind: 'approval', decision: 'accept' } }, h.controller('c1', 'person'))
    expect(gone).toMatchObject({ status: 409, body: { reason: 'not-open' } })
  })

  it('an agent controller reading another agent’s ACP session is refused', async () => {
    const h = rig()
    const mine = h.controller('c1', 'agent')
    for (const [cmd, args] of [
      ['sessions-facts', { id: THEIRS }],
      ['sessions-conversation', { id: THEIRS }],
      ['sessions-cancel', { id: THEIRS }],
      ['sessions-option', { id: THEIRS, config: 'mode', value: 'code' }],
      ['sessions-stop', { id: THEIRS }]
    ] as const) {
      const r = await h.call(cmd, args, mine)
      expect(r.status, cmd).toBe(403)
      expect(error(r), cmd).toContain(THEIRS)
    }
    expect(h.acp.cancel).not.toHaveBeenCalled()
    expect(h.acp.stop).not.toHaveBeenCalled()
    // Its own, and a person's controller, are answered
    expect((await h.call('sessions-facts', { id: ACP }, mine)).status).toBe(200)
    expect((await h.call('sessions-facts', { id: THEIRS }, h.controller('c3', 'person'))).status).toBe(200)
  })
})

// S5 Task 10: `sessions-resume { id, checkpoint? }` resumes an ACP session natively, or with --checkpoint starts a new one
// briefed from its record; a change answered here, held to the agent rules and the caller's sandbox like the others.
describe('sessions-resume through remoteSessions (S5 Task 10)', () => {
  it('sessions-resume answers through change() and a paired controller may send it', async () => {
    expect(REMOTE_SESSION_CHANGES.has('sessions-resume')).toBe(true)
    const h = rig()
    let marks = 0
    const marked = () => void (marks += 1)
    expect(await h.remote.change('sessions-resume', { id: ACP }, marked)).toEqual({ status: 200, body: row(ACP) })
    expect(h.acp.resume).toHaveBeenLastCalledWith(ACP, { checkpoint: false }, { callerBoxed: false })
    // --checkpoint answers the new session's row
    h.acp.resume.mockResolvedValueOnce({ ...row(RESTARTED), restartOf: ACP })
    expect(await h.remote.change('sessions-resume', { id: ACP, checkpoint: true }, marked)).toEqual({ status: 200, body: { ...row(RESTARTED), restartOf: ACP } })
    expect(h.acp.resume).toHaveBeenLastCalledWith(ACP, { checkpoint: true }, { callerBoxed: false })
    expect(marks).toBe(2)

    // --checkpoint is a switch; and an id that is no agent session is said as such
    const flag = (await h.remote.change('sessions-resume', { id: ACP, checkpoint: 'yes' }, marked))!
    expect(flag.status).toBe(400)
    expect(error(flag)).toContain('--checkpoint')
    const other = (await h.remote.change('sessions-resume', { id: 'ses-1' }, marked))!
    expect(other).toEqual({ status: 400, body: { error: 'sessions-resume is for an agent session started with --agent; ses-1 is not one' } })
    expect((await h.remote.change('sessions-resume', { id: 'acp_000000000000' }, marked))!.status).toBe(404)

    // Each refusal keeps its code: the binding's field, a resume the agent cannot do, the lifecycle, the policy
    const refusals: Array<[unknown, number, Record<string, unknown>]> = [
      [new BindingRefused('args'), 409, { error: new BindingRefused('args').message, code: 'BINDING_MISMATCH', field: 'args' }],
      [Object.assign(new Error(UNSUPPORTED_RESUME), { code: 'UNSUPPORTED_CAPABILITY' }), 409, { error: UNSUPPORTED_RESUME, code: 'UNSUPPORTED_CAPABILITY' }],
      [Object.assign(new Error(`session ${ACP} is ready: only a disconnected or unknown session is resumed`), { code: 'BUSY' }), 409, { error: `session ${ACP} is ready: only a disconnected or unknown session is resumed` }],
      [new Error('ENFORCE_UNAVAILABLE: acp-agent'), 409, { error: 'ENFORCE_UNAVAILABLE: acp-agent', code: 'ENFORCE_UNAVAILABLE' }],
      [new Error('SANDBOX_UNAVAILABLE: acp-agent'), 409, { error: 'SANDBOX_UNAVAILABLE: acp-agent', code: 'SANDBOX_UNAVAILABLE' }],
      [Object.assign(new Error('no agent is registered as ext_0000abcd'), { code: 'NOT_FOUND' }), 404, { error: 'no agent is registered as ext_0000abcd' }],
      [Object.assign(new Error('the agent did not offer session/resume'), { code: 'UNSUPPORTED_CAPABILITY', agent: 'Gemini' }), 409, { error: 'the agent did not offer session/resume', code: 'UNSUPPORTED_CAPABILITY' }],
      [Object.assign(new Error('Gemini 0.1 is too old'), { code: 'UNSUPPORTED_VERSION', agent: 'Gemini' }), 424, { error: 'Gemini 0.1 is too old', code: 'UNSUPPORTED_VERSION', agent: 'Gemini' }],
      [Object.assign(new Error('the Host is shutting down'), { code: 'CANCELED' }), 409, { error: 'the Host is shutting down', code: 'CANCELED' }],
      // Round 3 fix round, H1: another session holds its conversation, named as an agent terminal's resume names it
      [
        Object.assign(new Error('conversation p1 is open in session agt_0123456789ab on this Host: continue it there'), { code: 'CONVERSATION_OPEN', details: { sessionId: 'agt_0123456789ab' } }),
        409,
        { error: 'conversation p1 is open in session agt_0123456789ab on this Host: continue it there', code: 'CONVERSATION_OPEN', details: { sessionId: 'agt_0123456789ab' } }
      ]
    ]
    for (const [e, status, body] of refusals) {
      h.acp.resume.mockRejectedValueOnce(e)
      expect(await h.remote.change('sessions-resume', { id: ACP }, marked), String(body.error)).toEqual({ status, body })
    }
    expect(marks).toBe(2)

    // Through the Host's command entry: a person's controller may send it, an agent controller only for its own session
    expect((await h.call('sessions-resume', { id: ACP }, h.controller('c1', 'person'))).status).toBe(200)
    expect((await h.call('sessions-resume', { id: ACP, checkpoint: true }, h.controller('c1', 'agent'))).status).toBe(200)
    const theirs = await h.call('sessions-resume', { id: THEIRS }, h.controller('c1', 'agent'))
    expect(theirs.status).toBe(403)
    expect(error(theirs)).toContain(THEIRS)
    expect(h.acp.resume).not.toHaveBeenCalledWith(THEIRS, expect.anything(), expect.anything())
  })

  // Model profiles, Task 7: a person accepts a model profile that changed; an agent may not accept it for them
  it('passes acceptModelChange on, answers MODEL_PROFILE_CHANGED 409 with its details, and refuses the acceptance to an agent', async () => {
    const h = rig()
    let marks = 0
    const marked = () => void (marks += 1)
    const details = { change: { kind: 'changed', name: 'GPT OSS', from: { modelId: 'gpt-oss:20b', baseUrl: 'http://127.0.0.1:11434' }, to: { modelId: 'qwen3:4b', baseUrl: 'http://127.0.0.1:11434' } }, terminalKeepsLast: false }
    const changed = Object.assign(new Error('model profile GPT OSS changed since this conversation started'), { code: 'MODEL_PROFILE_CHANGED', details })
    h.acp.resume.mockRejectedValueOnce(changed)
    expect(await h.remote.change('sessions-resume', { id: ACP }, marked)).toEqual({ status: 409, body: { error: changed.message, code: 'MODEL_PROFILE_CHANGED', details } })
    expect(marks).toBe(0)
    expect(await h.remote.change('sessions-resume', { id: ACP, acceptModelChange: true }, marked)).toEqual({ status: 200, body: row(ACP) })
    expect(h.acp.resume).toHaveBeenLastCalledWith(ACP, { checkpoint: false, acceptModelChange: true }, { callerBoxed: false })
    await h.remote.change('sessions-resume', { id: ACP, checkpoint: true, acceptModelChange: true }, marked)
    expect(h.acp.resume).toHaveBeenLastCalledWith(ACP, { checkpoint: true, acceptModelChange: true }, { callerBoxed: false })
    // A switch, with no value
    const flag = (await h.remote.change('sessions-resume', { id: ACP, acceptModelChange: 'yes' }, marked))!
    expect(flag.status).toBe(400)
    expect(error(flag)).toContain('--accept-model-change')
    // An agent, on its own session too, may not accept the change for the person; a person's controller may
    h.acp.resume.mockClear()
    const agent = await h.call('sessions-resume', { id: ACP, acceptModelChange: true }, h.controller('c1', 'agent'))
    expect(agent.status).toBe(403)
    expect(error(agent)).toContain('person')
    expect(h.acp.resume).not.toHaveBeenCalled()
    expect((await h.call('sessions-resume', { id: ACP, acceptModelChange: true }, h.controller('c1', 'person'))).status).toBe(200)
    expect((await h.call('sessions-resume', { id: ACP, acceptModelChange: true }, h.cli)).status).toBe(200)
  })

  // Ruling 29: a chat reopened on its model profile whose agent did not take the profile's model, a 424 with its reason
  it('answers MODEL_PROFILE_NOT_SELECTABLE as a 424 with its reason, and marks nothing', async () => {
    const h = rig()
    let marks = 0
    const refused = Object.assign(new Error('OpenCode does not offer ollama/qwen3:4b'), { code: 'MODEL_PROFILE_NOT_SELECTABLE', reason: 'model-not-offered', agent: 'OpenCode' })
    h.acp.resume.mockRejectedValueOnce(refused)
    expect(await h.remote.change('sessions-resume', { id: ACP, acceptModelChange: true }, () => void (marks += 1))).toEqual({
      status: 424,
      body: { error: refused.message, code: 'MODEL_PROFILE_NOT_SELECTABLE', reason: 'model-not-offered' }
    })
    expect(marks).toBe(0)
  })

  it('sessions-resume from a sandboxed session is passed on as boxed, so the manager refuses it', async () => {
    // UA-18: orch.ts gives every remote change its caller's sandbox (remoteCallerOf)
    const h = rig({ sandboxed: 'ses-1' })
    // The session ses-1's shell started it, so the agent rules let it through to the manager
    const base = h.acp.record
    h.acp.record = (id: string) => (id === ACP ? { ...base(id)!, createdBy: 'ses-1' } : base(id))
    await h.call('sessions-resume', { id: ACP, checkpoint: true }, h.cli, 'ses-1')
    expect(h.acp.resume).toHaveBeenLastCalledWith(ACP, { checkpoint: true }, { callerBoxed: true })
    await h.call('sessions-resume', { id: ACP }, h.cli, '')
    expect(h.acp.resume).toHaveBeenLastCalledWith(ACP, { checkpoint: false }, { callerBoxed: false })
  })
})
