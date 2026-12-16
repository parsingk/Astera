// `agent-send` (release step 5 task 1): the internal command the app's scheduler and the Host's Slack type into an agent
// session through. The Host's input path (host/agentInput.ts) is a fake here; its own rules are host/agentInput.test.ts's.
import { describe, it, expect, vi } from 'vitest'
import { handleCommand, type OrchServerDeps } from './command'
import { emptyState } from './state'
import type { AgentInput, AgentInputResult } from '../sessions/agentInput'

const AGT = 'agt_0123456789ab'
const shell = { sessionId: '', role: 'cli' as const }

const depsWith = (answer?: AgentInputResult | Error): { deps: OrchServerDeps; deliver: ReturnType<typeof vi.fn> } => {
  const deliver = vi.fn(async () => {
    if (answer instanceof Error) throw answer
    return answer ?? { ok: true as const }
  })
  const input: AgentInput = { deliver: deliver as AgentInput['deliver'] }
  const box = { state: emptyState() }
  const deps = {
    getState: () => box.state,
    setState: async (n: typeof box.state) => void (box.state = n),
    listAccounts: () => [],
    now: () => '2026-12-12T00:00:00.000Z',
    agentInput: input
  } as unknown as OrchServerDeps
  return { deps, deliver }
}

describe('agent-send', () => {
  it('answers 200 and passes the id, text and who', async () => {
    const { deps, deliver } = depsWith()
    expect(await handleCommand(deps, shell, 'agent-send', { id: AGT, text: 'go', by: 'schedule' })).toEqual({ status: 200, body: { ok: true } })
    expect(deliver).toHaveBeenCalledWith(AGT, 'go', 'schedule')
  })

  it.each<[AgentInputResult, number, string, unknown]>([
    [{ ok: false, code: 'NOT_FOUND' }, 404, 'NOT_FOUND', undefined],
    [{ ok: false, code: 'ENDED' }, 409, 'SESSION_ENDED', undefined],
    [{ ok: false, code: 'EMPTY' }, 400, 'EMPTY_TEXT', undefined],
    [{ ok: false, code: 'BUSY', reason: 'prompt' }, 409, 'AGENT_BUSY', { reason: 'prompt' }],
    [{ ok: false, code: 'BUSY', reason: 'not-ready' }, 409, 'AGENT_BUSY', { reason: 'not-ready' }],
    [{ ok: false, code: 'BUSY', reason: 'prompt', typed: true }, 409, 'AGENT_BUSY', { reason: 'prompt', typed: true }],
    [{ ok: false, code: 'ENDED', typed: true }, 409, 'SESSION_ENDED', { typed: true }]
  ])('%j answers %i %s', async (result, status, code, details) => {
    const { deps } = depsWith(result)
    const r = await handleCommand(deps, shell, 'agent-send', { id: AGT, text: 'go', by: 'slack' })
    expect(r.status).toBe(status)
    const body = r.body as { code: string; details?: unknown }
    expect(body.code).toBe(code)
    expect(body.details).toEqual(details)
  })

  it('an empty text answers 400 EMPTY_TEXT, not the uncoded missing-argument 400', async () => {
    const { deps, deliver } = depsWith()
    const r = await handleCommand(deps, shell, 'agent-send', { id: AGT, text: '', by: 'slack' })
    expect(r.status).toBe(400)
    expect((r.body as { code: string }).code).toBe('EMPTY_TEXT')
    expect(deliver).not.toHaveBeenCalled()
  })

  it('a delivery that throws is a 409 naming the session', async () => {
    const { deps } = depsWith(new Error('boom'))
    const r = await handleCommand(deps, shell, 'agent-send', { id: AGT, text: 'go', by: 'slack' })
    expect(r.status).toBe(409)
    expect((r.body as { error: string }).error).toContain('boom')
  })

  // Release step 7: the browser's send from the app is the person's own
  it("takes a person's send from the app", async () => {
    const { deps, deliver } = depsWith()
    expect(await handleCommand(deps, shell, 'agent-send', { id: AGT, text: 'go', by: 'person' })).toEqual({ status: 200, body: { ok: true } })
    expect(deliver).toHaveBeenCalledWith(AGT, 'go', 'person')
  })

  it('refuses missing or wrong arguments with 400', async () => {
    const { deps, deliver } = depsWith()
    expect((await handleCommand(deps, shell, 'agent-send', { text: 'go', by: 'slack' })).status).toBe(400)
    expect((await handleCommand(deps, shell, 'agent-send', { id: AGT, by: 'slack' })).status).toBe(400)
    expect((await handleCommand(deps, shell, 'agent-send', { id: AGT, text: 'go', by: 'agent' })).status).toBe(400)
    expect((await handleCommand(deps, shell, 'agent-send', { id: AGT, text: 'go', by: 'Person' })).status).toBe(400)
    expect((await handleCommand(deps, shell, 'agent-send', { id: AGT, text: 'go' })).status).toBe(400)
    const bad = await handleCommand(deps, shell, 'agent-send', { id: AGT, text: 'go', by: 'agent' })
    expect((bad.body as { error: string }).error).toContain("'person'")
    expect(deliver).not.toHaveBeenCalled()
  })

  it('is a 409 when this caller holds no agent input', async () => {
    const { deps } = depsWith()
    const { agentInput: _drop, ...without } = deps as unknown as Record<string, unknown>
    void _drop
    const r = await handleCommand(without as unknown as OrchServerDeps, shell, 'agent-send', { id: AGT, text: 'go', by: 'slack' })
    expect(r.status).toBe(409)
  })
})
