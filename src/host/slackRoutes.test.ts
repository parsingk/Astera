import { describe, it, expect, vi } from 'vitest'
import { hostInboxRoutes } from './slackRoutes'
import type { AgentInput } from '../core/sessions/agentInput'

function rig(o: { hostWrites?: boolean; hostHolds?: boolean; app?: boolean; appAnswer?: unknown; agentInput?: AgentInput | null } = {}) {
  const writes: Array<[string, string]> = []
  const act = vi.fn(async (name: string) => (name === 'chatSend' ? { sent: true } : (o.appAnswer ?? { answered: true })))
  const chats = {
    has: (id: string) => id === 'c1' && (o.hostHolds ?? true),
    isWriter: (id: string) => id === 'c1' && (o.hostWrites ?? true),
    send: vi.fn(async () => {}),
    requests: () => [{ id: 'r1', kind: 'approval' as const, about: { tool: 'Bash', lines: [] }, decisions: ['accept' as const, 'decline' as const] }],
    answerCard: vi.fn(async () => {})
  }
  const routes = hostInboxRoutes({
    registry: {
      // An agent terminal's pty is a session pty too (registry.ts sessionPty): only its note tells it apart
      sessionPty: (id) => (id === 's1' ? 'p1' : id === 'agt_1' ? 'pa' : null),
      metaOf: (p) => (p === 'pa' ? { kind: 'agent', id: 'agt_1', restore: {} } : p === 'p1' ? { kind: 'session', id: 's1', restore: {} } : null),
      write: (p, data) => { writes.push([p, data]) },
      lastOutput: (p) => (p === 'p1' ? 1234 : null)
    },
    procs: { list: () => [{ id: 'q1', pid: 1, alive: true, meta: { kind: 'chat', id: 'c1', restore: {} } }, { id: 'q2', pid: 2, alive: true, meta: { kind: 'chat', id: 'c2', restore: {} } }] },
    chats,
    notifier: {
      chatRequestOf: (id) => (id === 'c2' ? { id: 'r9', kind: 'approval', about: { tool: 'Edit', lines: [] }, decisions: ['accept', 'decline'] } : null),
      isAgent: (id) => id === 'agt_1' || id === 'acp_1'
    },
    server: () => ({ hasApp: () => o.app ?? true, act }),
    agentInput: () => (o.agentInput === undefined ? null : o.agentInput)
  })
  return { routes, writes, act, chats }
}

describe('hostInboxRoutes (Slack in the Host Task 7, spec §3.4)', () => {
  it('types a terminal reply into the session\'s live pty, and answers false for a session with none', () => {
    const h = rig()
    expect(h.routes.write('s1', 'hi')).toBe(true)
    expect(h.routes.write('gone', 'hi')).toBe(false)
    expect(h.writes).toEqual([['p1', 'hi']])
    expect(h.routes.isChat!('c1')).toBe(true)
    expect(h.routes.isChat!('s1')).toBe(false)
  })

  // Codex swallows an Enter that comes right after a long text (openai/codex#56982): the inbox's Enter waits for the
  // session's pty to have drawn the reply and gone quiet, read from the registry
  it('answers the session\'s pty\'s last output, and null for a session with none', () => {
    const h = rig()
    expect(h.routes.lastOutputAt!('s1')).toBe(1234)
    expect(h.routes.lastOutputAt!('gone')).toBe(null)
  })

  // Review Focus 3.
  it('a reply to a chat the app writes goes to the app\'s chatSend, never to the Host adapter', async () => {
    const h = rig({ hostWrites: false })
    await h.routes.deliverChat!('c1', 'next turn')
    // A person's reply, so the app writes it marked as a person's (observe deferred fix round 2, Important a)
    expect(h.act).toHaveBeenCalledWith('chatSend', ['c1', 'next turn', { person: true }])
    expect(h.chats.send).not.toHaveBeenCalled()
    const w = rig()
    await w.routes.deliverChat!('c1', 'next turn')
    // A person's reply: written as a person's line (observe deferred fix round 1, Important 1)
    expect(w.chats.send).toHaveBeenCalledWith('c1', 'next turn', undefined, { person: true })
    expect(w.act).not.toHaveBeenCalled()
  })

  it('a card answer follows the writer rule: the Host adapter, else the app\'s slackChatAnswer', async () => {
    const h = rig()
    await h.routes.answerChat!('c1', 'r1', { kind: 'approval', decision: 'accept' })
    expect(h.chats.answerCard).toHaveBeenCalledWith('c1', 'r1', { kind: 'approval', decision: 'accept' })
    const a = rig({ hostWrites: false })
    await a.routes.answerChat!('c1', 'r1', { kind: 'question', answers: [] })
    expect(a.act).toHaveBeenCalledWith('slackChatAnswer', ['c1', 'r1', { kind: 'question', answers: [] }])
    const refused = rig({ hostWrites: false, appAnswer: { answered: false, reason: 'not-open' } })
    await expect(refused.routes.answerChat!('c1', 'r1', { kind: 'approval', decision: 'accept' })).rejects.toThrow(/not-open/)
  })

  it('refuses a chat reply when nobody holds the session, and reads the card from where it lives (P18)', async () => {
    const h = rig({ hostWrites: false, app: false })
    await expect(h.routes.deliverChat!('c1', 'x')).rejects.toThrow(/nobody/)
    expect(h.routes.pendingRequest!('c1')?.id).toBe('r1')
    expect(h.routes.pendingRequest!('c2')?.id).toBe('r9')
  })

  // Release step 5 (spec §2): an Enter at an agent's prompt approves it, so a reply reaches an agent session only through
  // agentInput, and the raw pty writer never types into an agent's pty, even were a reply routed there.
  it('never writes into an agent terminal\'s pty', () => {
    const h = rig()
    expect(h.routes.write('agt_1', '1')).toBe(false)
    expect(h.writes).toEqual([])
  })

  it('a reply to an agent session goes to agentInput as a Slack reply, and is refused without one', async () => {
    const deliver = vi.fn(async () => ({ ok: false as const, code: 'BUSY' as const, reason: 'prompt' as const }))
    const h = rig({ agentInput: { deliver } })
    expect(h.routes.isAgent!('agt_1')).toBe(true)
    expect(h.routes.isAgent!('acp_1')).toBe(true)
    expect(h.routes.isAgent!('s1')).toBe(false)
    expect(await h.routes.deliverAgent!('acp_1', 'run the tests')).toEqual({ ok: false, code: 'BUSY', reason: 'prompt' })
    expect(deliver).toHaveBeenCalledWith('acp_1', 'run the tests', 'slack')
    expect(h.act).not.toHaveBeenCalled()
    expect(h.chats.answerCard).not.toHaveBeenCalled()
    await expect(rig().routes.deliverAgent!('agt_1', 'x')).rejects.toThrow(/no input path/)
  })
})
