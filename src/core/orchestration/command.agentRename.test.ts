// `agent-rename` (release step 7, task 1): the internal command the app names an Antigravity or OpenCode session with, an
// agent terminal (`agt_`) or an agent chat (`acp_`). The Host's managers are fakes here; their own rules are
// host/agentTerminals.test.ts's and host/acpSessions.test.ts's, and the Host's app-only gate host/orch.test.ts's.
import { describe, it, expect, vi } from 'vitest'
import { handleCommand, type OrchServerDeps } from './command'
import { emptyState } from './state'

const AGT = 'agt_0123456789ab'
const ACP = 'acp_0123456789ab'
const app = { sessionId: 'app:ui', role: 'app' as const }

const depsWith = (o: { held?: string[]; throws?: Error } = {}) => {
  const held = new Set(o.held ?? [AGT, ACP])
  const rename = (kind: string) =>
    vi.fn(async (id: string, _title: string | null) => {
      if (o.throws) throw o.throws
      void kind
      return held.has(id)
    })
  const terminals = { create: vi.fn(), list: () => [], stop: vi.fn(), rename: rename('terminal') }
  const acp = { rename: rename('chat') }
  const box = { state: emptyState() }
  const deps = {
    getState: () => box.state,
    setState: async (n: typeof box.state) => void (box.state = n),
    listAccounts: () => [],
    now: () => '2026-12-12T00:00:00.000Z',
    agentTerminals: terminals,
    acpSessions: acp
  } as unknown as OrchServerDeps
  return { deps, terminals, acp }
}

describe('agent-rename', () => {
  it('names an agent terminal or an agent chat as the app gives it, normalized, and answers the name', async () => {
    const { deps, terminals, acp } = depsWith()
    expect(await handleCommand(deps, app, 'agent-rename', { id: AGT, title: '  쿠폰  고치기 ' })).toEqual({ status: 200, body: { ok: true, title: '쿠폰 고치기' } })
    expect(terminals.rename).toHaveBeenCalledWith(AGT, '쿠폰 고치기')
    expect(await handleCommand(deps, app, 'agent-rename', { id: ACP, title: 'a\u0007b' })).toEqual({ status: 200, body: { ok: true, title: 'ab' } })
    expect(acp.rename).toHaveBeenCalledWith(ACP, 'ab')
    expect(terminals.rename).toHaveBeenCalledTimes(1)
  })

  it('a blank name, or null, clears it', async () => {
    const { deps, terminals, acp } = depsWith()
    expect(await handleCommand(deps, app, 'agent-rename', { id: AGT, title: '   ' })).toEqual({ status: 200, body: { ok: true, title: null } })
    expect(await handleCommand(deps, app, 'agent-rename', { id: ACP, title: null })).toEqual({ status: 200, body: { ok: true, title: null } })
    expect(terminals.rename).toHaveBeenCalledWith(AGT, null)
    expect(acp.rename).toHaveBeenCalledWith(ACP, null)
  })

  it('is the app’s alone: an agent session, a shell, MCP and a plugin are refused 403 before anything is named', async () => {
    const { deps, terminals, acp } = depsWith()
    for (const caller of [
      { sessionId: AGT, role: 'cli' as const },
      { sessionId: '', role: 'cli' as const },
      { sessionId: '', role: 'mcp' as const },
      { sessionId: '', role: 'plugin' as const },
      { sessionId: '' }
    ])
      expect((await handleCommand(deps, caller, 'agent-rename', { id: AGT, title: 'x' })).status, JSON.stringify(caller)).toBe(403)
    expect(terminals.rename).not.toHaveBeenCalled()
    expect(acp.rename).not.toHaveBeenCalled()
  })

  it('an id no manager holds, and one that is no agent session, is 404 NOT_FOUND', async () => {
    const { deps } = depsWith({ held: [] })
    for (const id of [AGT, ACP, 'sess_1', 'agt_0123456789AB']) {
      const r = await handleCommand(deps, app, 'agent-rename', { id, title: 'x' })
      expect(r.status, id).toBe(404)
      expect((r.body as { code?: string }).code).toBe('NOT_FOUND')
    }
  })

  it('refuses a missing id, and a name that is neither text nor null, with 400', async () => {
    const { deps, terminals } = depsWith()
    expect((await handleCommand(deps, app, 'agent-rename', { title: 'x' })).status).toBe(400)
    expect((await handleCommand(deps, app, 'agent-rename', { id: AGT })).status).toBe(400)
    expect((await handleCommand(deps, app, 'agent-rename', { id: AGT, title: 7 })).status).toBe(400)
    expect(terminals.rename).not.toHaveBeenCalled()
  })

  it('is a 409 when this caller holds no agent sessions, and when the manager fails', async () => {
    const { deps } = depsWith()
    const { agentTerminals: _t, acpSessions: _a, ...without } = deps as unknown as Record<string, unknown>
    void _t
    void _a
    expect((await handleCommand(without as unknown as OrchServerDeps, app, 'agent-rename', { id: AGT, title: 'x' })).status).toBe(409)
    expect((await handleCommand(without as unknown as OrchServerDeps, app, 'agent-rename', { id: ACP, title: 'x' })).status).toBe(409)
    const failing = depsWith({ throws: new Error('disk full') })
    const r = await handleCommand(failing.deps, app, 'agent-rename', { id: AGT, title: 'x' })
    expect(r.status).toBe(409)
    expect((r.body as { error: string }).error).toContain('disk full')
  })
})
