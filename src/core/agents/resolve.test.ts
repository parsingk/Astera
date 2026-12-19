import { describe, expect, it } from 'vitest'
import { parseInitialize } from '../acp/handshake'
import { catalogEntry, catalogIdOf, customEntry } from './catalog'
import { resolveAgent, type AdmissionContext, type AgentInstance } from './resolve'

const ctx = (o: Partial<AdmissionContext> = {}): AdmissionContext => ({ platform: 'win32', jobSandboxed: false, callerSandboxed: false, ...o })
const ext = (preset?: 'opencode'): AgentInstance => ({ kind: 'external', id: 'ext_0123abcd', name: 'x', command: 'opencode', args: ['acp'], preset, trusted: true, env: [] })
const oc = catalogEntry('opencode')!

describe('resolveAgent', () => {
  it('an external instance in a sandboxed Job is not eligible as worker or reviewer', () => {
    const r = resolveAgent(oc, ext('opencode'), ctx({ jobSandboxed: true }))
    for (const role of ['worker', 'reviewer'] as const) {
      expect(r.roles[role].eligible).toBe(false)
      expect(r.roles[role].reason).toContain('sandbox')
    }
  })
  it('a sandboxed caller cannot delegate to an external instance', () => {
    const r = resolveAgent(oc, ext('opencode'), ctx({ callerSandboxed: true }))
    expect(r.roles.worker.eligible).toBe(false)
    expect(r.roles.worker.reason).toContain('sandbox')
    expect(r.roles.reviewer.eligible).toBe(true)
  })
  it('sandbox flags do not affect an account instance', () => {
    const r = resolveAgent(catalogEntry('claude')!, { kind: 'account', provider: 'claude', accountIds: ['a'] }, ctx({ jobSandboxed: true, callerSandboxed: true }))
    expect(Object.values(r.roles).every(x => x.eligible && x.status === 'supported')).toBe(true)
  })
  it('an account instance without accounts needs AUTH_REQUIRED', () => {
    const r = resolveAgent(catalogEntry('codex')!, { kind: 'account', provider: 'codex', accountIds: [] }, ctx())
    for (const x of Object.values(r.roles)) { expect(x.eligible).toBe(false); expect(x.reason).toContain('AUTH_REQUIRED') }
  })
  it('installed:false makes every role ineligible with reason NOT_INSTALLED; undefined is not checked', () => {
    const off = resolveAgent(oc, ext('opencode'), ctx({ installed: false }))
    for (const x of Object.values(off.roles)) { expect(x.eligible).toBe(false); expect(x.reason).toContain('NOT_INSTALLED') }
    const unknown = resolveAgent(oc, ext('opencode'), ctx())
    expect(unknown.roles.worker.eligible).toBe(true)
    expect(resolveAgent(oc, ext('opencode'), ctx({ installed: true })).roles.worker.eligible).toBe(true)
  })
  it('a role with a real-account record is supported and stays eligible (OpenCode worker and reviewer, R3 2026-12-11)', () => {
    const r = resolveAgent(oc, ext('opencode'), ctx())
    expect(r.roles.worker).toMatchObject({ eligible: true, status: 'supported' })
    expect(r.roles.reviewer).toMatchObject({ eligible: true, status: 'supported' })
  })
  it('the coordinator role of OpenCode is supported (R3 real runs) with or without an MCP handshake, since it runs from its own terminal shell', () => {
    const h = parseInitialize({ protocolVersion: 1, agentCapabilities: { loadSession: true } })
    for (const c of [ctx(), ctx({ handshake: h })]) {
      const r = resolveAgent(oc, ext('opencode'), c)
      expect(r.roles.coordinator).toMatchObject({ eligible: true, status: 'supported' })
      expect(r.roles.interactive).toMatchObject({ eligible: true, status: 'supported' })
    }
  })
  it("a handshake without loadSession and without resume makes resume 'checkpoint-restart', still unverified", () => {
    const none = resolveAgent(oc, ext('opencode'), ctx({ handshake: parseInitialize({ protocolVersion: 1, agentCapabilities: {} }) }))
    expect(none.capabilities.resume).toMatchObject({ status: 'unverified', value: 'checkpoint-restart', reason: 'the agent declared neither loadSession nor session resume at initialize: Astera restarts it from its record' })
    expect(none.capabilities.resume.evidence).toEqual(oc.capabilities.resume.evidence)
    const ok = resolveAgent(oc, ext('opencode'), ctx({ handshake: parseInitialize({ protocolVersion: 1, agentCapabilities: { loadSession: true } }) }))
    expect(ok.capabilities.resume.status).toBe(oc.capabilities.resume.status)
    expect(resolveAgent(oc, ext('opencode'), ctx()).capabilities.resume).toEqual(oc.capabilities.resume)
  })
  it('a capability the catalog lacks is not enabled by the handshake', () => {
    const h = parseInitialize({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {}, resume: {} }, mcpCapabilities: { http: true } } })
    const r = resolveAgent(oc, ext('opencode'), ctx({ handshake: h }))
    expect(h.sessionCapabilities.fork).toBe(true)
    expect(r.capabilities.fork.status).toBe('unsupported')
    expect(r.capabilities.resume).toEqual(oc.capabilities.resume)
    expect(r.capabilities.mcp).toEqual(oc.capabilities.mcp)
  })
  it('never upgrades a status and does not mutate the catalog', () => {
    const before = JSON.stringify(oc)
    const r = resolveAgent(oc, ext('opencode'), ctx({ handshake: parseInitialize({}) }))
    expect(JSON.stringify(oc)).toBe(before)
    for (const [role, x] of Object.entries(r.roles)) expect(x.status, role).toBe(oc.capabilities.roles[role as keyof typeof oc.capabilities.roles].status)
    // A custom registration has no supported role (its coordinator is unsupported, the rest unverified), so a handshake that upgraded anything would show here
    const mine = customEntry('ext_0123abcd', 'Mine')
    const h = parseInitialize({ protocolVersion: 1, agentCapabilities: { loadSession: true } })
    const rc = resolveAgent(mine, { kind: 'external', id: 'ext_0123abcd', name: 'Mine', command: 'my-agent', args: [], trusted: false, env: [] }, ctx({ handshake: h }))
    for (const [role, x] of Object.entries(rc.roles)) {
      expect(x.status, role).not.toBe('supported')
      expect(x.status, role).toBe(mine.capabilities.roles[role as keyof typeof mine.capabilities.roles].status)
    }
  })
  it('admits a registered agent as a chat coordinator unless its instance is blocked', () => {
    const gemini = (trusted: boolean, installed?: boolean): AgentInstance => ({ kind: 'external', id: 'ext_0123abcd', name: 'Gemini', command: 'gemini', args: ['--acp'], preset: 'gemini', trusted, env: [] })
    const ok = resolveAgent(catalogEntry('gemini-cli')!, gemini(true), ctx())
    expect(ok.chatCoordinator).toEqual({ role: 'coordinator', eligible: true, status: 'unverified' })
    const blocked = resolveAgent(catalogEntry('gemini-cli')!, gemini(false), { ...ctx(), installed: false })
    expect(blocked.chatCoordinator).toMatchObject({ role: 'coordinator', eligible: false, status: 'unverified', reason: expect.stringContaining('NOT_INSTALLED') })
  })
  // Hermes (spec 2026-12-19): no reviewer and no terminal coordinator, each with its reason; a worker and a chat coordinator
  it('admits Hermes as a worker and a chat coordinator, and neither as a reviewer nor as a coordinator, saying why', () => {
    const hermes: AgentInstance = { kind: 'external', id: 'ext_0e0e0e0e', name: 'Hermes Agent', command: 'hermes', args: ['acp'], preset: 'hermes', trusted: true, env: [] }
    const r = resolveAgent(catalogEntry('hermes-agent')!, hermes, ctx())
    expect(r.roles.reviewer).toMatchObject({ eligible: false, reason: 'Hermes asks before no ordinary shell command, so a review cannot be held to reading' })
    expect(r.roles.coordinator).toMatchObject({ eligible: false, reason: "Astera hands Hermes's shell no session, so its terminal cannot coordinate; its chat can" })
    expect(r.roles.worker.eligible).toBe(true)
    expect(r.chatCoordinator.eligible).toBe(true)
  })
  it('resolves a custom registration like any ACP agent', () => {
    const id = catalogIdOf({ id: 'ext_0123abcd', command: 'my-agent', args: [] })
    expect(id).toBe('custom.ext_0123abcd')
    const r = resolveAgent(customEntry(id, 'Mine'), { kind: 'external', id: 'ext_0123abcd', name: 'Mine', command: 'my-agent', args: [], trusted: false, env: [] }, ctx())
    expect(r.agentId).toBe(id)
    expect(r.roles.worker).toMatchObject({ eligible: true, status: 'unverified' })
    expect(r.roles.coordinator.eligible).toBe(false)
  })
})
