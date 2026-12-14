// What decides whether an ACP session may be resumed natively (S5 Task 10, spec 4.5, 10.2): the binding it was started
// with, checked before anything is spawned and again when the agent answers initialize, and the briefing a checkpoint
// restart sends when it may not. The manager's own resume and restart are acpSessions.test.ts's.
import { describe, it, expect } from 'vitest'
import type { HandshakeFacts } from '../core/acp/handshake'
import type { AcpBinding } from '../core/acpSessions/registry'
import type { ConvTurn } from '../core/history/convTypes'
import type { ExternalReviewer } from '../core/settings/externalReviewers'
import { ACP_LOAD_OPEN_MS, BindingRefused, bindingMismatch, checkpointBriefing, coordinatorRestartPrompt, handshakeMismatch, shownHandshake, UNSUPPORTED_RESUME } from './acpResume'
import { OPEN_TIMEOUT_MS } from '../core/acp/connection'

const REG: ExternalReviewer = { id: 'ext_0000abcd', name: 'Fake Agent', command: 'C:/tools/agent.exe', args: ['--acp', '--quiet'] }
const BINDING: AcpBinding = {
  instanceId: 'ext_0000abcd',
  command: 'C:/tools/agent.exe',
  args: ['--acp', '--quiet'],
  agentName: 'fake-v1',
  agentVersion: '1.0.0',
  runtimeId: 'loc_0123456789abcdef',
  cwd: 'D:/work/홍 길동',
  providerSessionId: 'p1'
}
const NOW = { registration: REG, runtimeId: 'loc_0123456789abcdef' }

function handshake(agent: HandshakeFacts['agent']): HandshakeFacts {
  return {
    protocolVersion: 1,
    agent,
    loadSession: true,
    sessionCapabilities: { resume: true, list: false, close: false, fork: false },
    mcp: { stdio: true, http: false, sse: false },
    prompt: { image: false, embeddedContext: false },
    authMethods: []
  }
}

describe('bindingMismatch', () => {
  it('is null for the registration, runtime and folder the session was started with', () => {
    expect(bindingMismatch(BINDING, NOW)).toBeNull()
    // A registration renamed in Settings is the same agent: the row keeps its first name, the binding does not hold it
    expect(bindingMismatch(BINDING, { ...NOW, registration: { ...REG, name: 'Renamed' } })).toBeNull()
  })

  it('names instance when the ext_ registration is gone', () => {
    expect(bindingMismatch(BINDING, { ...NOW, registration: undefined })).toBe('instance')
    expect(bindingMismatch(BINDING, { ...NOW, registration: { ...REG, id: 'ext_ffffffff' } })).toBe('instance')
  })

  it("names command, then args, as the registration's own values have them now", () => {
    expect(bindingMismatch(BINDING, { ...NOW, registration: { ...REG, command: 'C:/tools/other.exe' } })).toBe('command')
    expect(bindingMismatch(BINDING, { ...NOW, registration: { ...REG, args: ['--acp'] } })).toBe('args')
    expect(bindingMismatch(BINDING, { ...NOW, registration: { ...REG, args: ['--quiet', '--acp'] } })).toBe('args')
    expect(bindingMismatch(BINDING, { ...NOW, registration: { ...REG, args: ['--acp', '--quiet', '--verbose'] } })).toBe('args')
    // Both changed: the command is named, the first that differs
    expect(bindingMismatch(BINDING, { ...NOW, registration: { ...REG, command: 'x', args: [] } })).toBe('command')
  })

  it('names runtime for another local runtime id, after the registration', () => {
    expect(bindingMismatch(BINDING, { ...NOW, runtimeId: 'loc_ffffffffffffffff' })).toBe('runtime')
    // In order: instance, command, args, runtime
    expect(bindingMismatch(BINDING, { registration: { ...REG, args: [] }, runtimeId: 'loc_ffffffffffffffff' })).toBe('args')
    expect(bindingMismatch(BINDING, { registration: undefined, runtimeId: 'loc_ffffffffffffffff' })).toBe('instance')
  })
})

describe('handshakeMismatch', () => {
  it('is null for the same name and version, compared as they were kept: redacted and cut', () => {
    expect(handshakeMismatch(BINDING, handshake({ name: 'fake-v1', version: '1.0.0', title: 'A new title' }))).toBeNull()
    // The binding holds what shownHandshake kept; a long or secret-bearing name compares as it was kept, never raw
    const raw = handshake({ name: `fake apiKey: sk-abc123 ${'n'.repeat(300)}`, version: '9'.repeat(400) })
    const kept = shownHandshake(raw).agent
    expect(kept.name).not.toContain('sk-abc123')
    expect(handshakeMismatch({ ...BINDING, agentName: kept.name ?? null, agentVersion: kept.version ?? null }, raw)).toBeNull()
  })

  it('names agent-name, then agent-version; a version reported now and not then, or the reverse, is a mismatch', () => {
    expect(handshakeMismatch(BINDING, handshake({ name: 'other', version: '1.0.0' }))).toBe('agent-name')
    expect(handshakeMismatch(BINDING, handshake({ version: '1.0.0' }))).toBe('agent-name')
    expect(handshakeMismatch(BINDING, handshake({ name: 'other', version: '2.0.0' }))).toBe('agent-name')
    expect(handshakeMismatch(BINDING, handshake({ name: 'fake-v1', version: '1.0.1' }))).toBe('agent-version')
    expect(handshakeMismatch(BINDING, handshake({ name: 'fake-v1' }))).toBe('agent-version')
    expect(handshakeMismatch({ ...BINDING, agentVersion: null }, handshake({ name: 'fake-v1', version: '1.0.0' }))).toBe('agent-version')
    expect(handshakeMismatch({ ...BINDING, agentVersion: null }, handshake({ name: 'fake-v1' }))).toBeNull()
    expect(handshakeMismatch({ ...BINDING, agentName: null, agentVersion: null }, handshake({}))).toBeNull()
  })
})

describe('BindingRefused', () => {
  it('names the field, carries BINDING_MISMATCH and points to --checkpoint', () => {
    const e = new BindingRefused('args')
    expect(e).toBeInstanceOf(Error)
    expect(e.field).toBe('args')
    expect(e.code).toBe('BINDING_MISMATCH')
    expect(e.message).toBe("the session was started with another args; native resume is refused. Use sessions resume --checkpoint for a new session from this one's record")
    expect(UNSUPPORTED_RESUME).toBe("the agent offers neither session/resume nor session/load: use sessions resume --checkpoint for a new session from this one's record")
  })

  it('a load replay gets a deadline longer than an open (carried from Task 3)', () => {
    expect(ACP_LOAD_OPEN_MS).toBeGreaterThan(OPEN_TIMEOUT_MS)
  })
})

describe('checkpointBriefing', () => {
  const turn = (role: 'user' | 'assistant', parts: ConvTurn['parts'], i: number): ConvTurn => ({ id: `e${i}`, role, parts, timestamp: `2026-12-10T00:00:0${i}.000Z` })
  const editA = { kind: 'tool' as const, id: 't1', name: 'edit', target: 'Edit a.ts', outcome: null, paths: ['D:/work/a.ts'] }

  it('is the handover the tab resume formats, made from the journal’s turns', () => {
    const turns = [
      turn('user', [{ kind: 'text', text: 'fix the parser' }], 1),
      turn('assistant', [{ kind: 'text', text: 'looking at it' }, editA], 2),
      turn('user', [{ kind: 'text', text: 'and add a test (apiKey: sk-abc123secret4567890)' }], 3)
    ]
    const git = { branch: 'main', head: 'abc1234', changed: ['a.ts'], diffstat: '1 file changed' }
    const b = checkpointBriefing(turns, { cwd: 'D:/work', title: 'Parser work', git })
    expect(b).toContain('You are continuing an existing Astera session.')
    expect(b).toContain('CONVERSATION TITLE\nParser work')
    expect(b).toContain('- fix the parser')
    expect(b).toContain('and add a test')
    expect(b).not.toContain('sk-abc123secret4567890')
    expect(b).toContain('Working directory: D:/work')
    expect(b).toContain('Branch: main')
    expect(b).toContain('FILES TOUCHED IN THIS CONVERSATION\n- D:/work/a.ts')
    expect(b).toContain('BEFORE EDITING')
    // The same input gives the same briefing
    expect(checkpointBriefing(turns, { cwd: 'D:/work', title: 'Parser work', git })).toBe(b)
  })

  it('carries no delivery marker from an old news turn, in the handover or in the coordinator restart record', () => {
    // chatNewsPort's `carried` reads a marker in a user turn as proof a batch was carried: the briefing is the new chat's own user turn
    const turns = [
      turn('user', [{ kind: 'text', text: 'Astera: 1 new message for Run run_1 (Fix). [dlv_abc123]\n1. Task t_1 needs a decision.' }], 1),
      turn('assistant', [{ kind: 'text', text: 'on it, batch [dlv_abc123] noted' }], 2)
    ]
    const o = { cwd: 'D:/work', title: 'Run [dlv_abc123] chat', git: null }
    const b = checkpointBriefing(turns, o)
    expect(b).not.toContain('dlv_')
    expect(b).toContain('Task t_1 needs a decision.')
    expect(b).toContain('BEFORE EDITING')
    const c = coordinatorRestartPrompt('BRIEF', turns, o)
    expect(c).not.toContain('dlv_')
    expect(c).toContain('Task t_1 needs a decision.')
  })

  it('with no conversation in the record, is one line naming the folder', () => {
    const b = checkpointBriefing([], { cwd: 'D:/work/홍 길동', title: null, git: null })
    expect(b).toContain('D:/work/홍 길동')
    expect(b.split('\n')).toHaveLength(1)
    // A record of tool parts alone holds nothing the handover takes either
    expect(checkpointBriefing([turn('assistant', [editA], 1)], { cwd: 'D:/w', title: 'T', git: null }).split('\n')).toHaveLength(1)
  })
})
