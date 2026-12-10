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

const NOW = '2026-12-10T00:00:00.000Z'
const ACP = 'acp_0123456789ab'
const THEIRS = 'acp_ba9876543210'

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
    facts: (id: string) => (id === ACP || id === THEIRS ? { lifecycle: 'ready' as const, uncertain: false, agentName: 'Gemini', resume: false, load: true, trimmed: false, incomplete: false } : undefined),
    turnOf: () => ({ alive: true, status: 'waiting' as const, error: null, prompt: null }),
    conversation: vi.fn(async () => ({ turns: [{ role: 'assistant' as const, text: 'done' }] as never[], from: 0, more: false, available: true as const, version: 'v1' })),
    cancel: vi.fn(async () => ({ outcome: 'confirmed' as const })),
    stop: vi.fn(async () => ({ via: o.stopVia ?? ('session/close' as const) })),
    setOption: vi.fn(async () => options),
    gate: {
      open: vi.fn(() => [card]),
      answer: vi.fn(() => ({ answered: true as const }))
    }
  }
}

const rig = (o: { stopVia?: 'session/close' | 'kill' | 'already-closed' } = {}) => {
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
    remoteSessions: remote
  })
  const controller = (clientId: string, kind: ControllerPrincipal['kind']): OrchCaller =>
    ({ role: 'controller', principal: { clientId, name: 'laptop', permission: 'full-control', kind, surface: 'desktop' }, toOthers: () => {} }) as OrchCaller
  const cli = { role: 'cli', toOthers: () => {} } as unknown as OrchCaller
  const call = (cmd: string, args: Record<string, unknown>, from: OrchCaller, sessionId = '') => orch.call({ cmd, args, sessionId, from })
  return { acp, remote, killed, call, controller, cli }
}

const error = (r: { body: unknown }): string => (r.body as { error: string }).error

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
    expect((await h.remote.change('sessions-option', { id: ACP, config: 'mode', value: 'code' }, () => {}))!.status).toBe(409)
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
