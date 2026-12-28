import { describe, it, expect, vi, afterEach } from 'vitest'
import { TURN_ANSWER_DELAY_MS } from '../host/slackAgentSessions'
import { agentReplyDeps, createSlackAgentFeed, slackAgentDeliver } from './slackAgentFeed'
import { SlackInbox, type SocketClient } from '../core/slack/inbox'
import { hostAgentDriver } from './agentSend'

const AGT = 'agt_0123456789ab'
const ACP = 'acp_0123456789ab'
const ACP2 = 'acp_ba9876543210'

const setup = (o: { owns?: boolean; answer?: string | null | Error; terminalAnswer?: (id: string, c: { conversationId: string; agentKind: 'antigravity' | 'copilot' | 'opencode' }) => Promise<string | null> } = {}) => {
  const held = new Set<string>()
  const calls: string[] = []
  const logs: string[] = []
  const notifier = {
    registerAgent: vi.fn((a: { id: string; title: string; cwd: string }) => {
      held.add(a.id)
      calls.push(`register ${a.id} ${a.title} ${a.cwd}`)
    }),
    onAgentNeedsYou: vi.fn((id: string) => void calls.push(`needs ${id}`)),
    onAgentTurnDone: vi.fn((id: string, x: string | null) => void calls.push(`done ${id} ${x}`)),
    onAgentEnded: vi.fn((id: string) => void calls.push(`ended ${id}`)),
    rename: vi.fn((id: string, title: string) => void calls.push(`rename ${id} ${title}`)),
    isAgent: (id: string) => held.has(id)
  }
  const terminalAnswer = vi.fn(o.terminalAnswer ?? (async () => null))
  const feed = createSlackAgentFeed({
    notifier,
    owns: () => o.owns ?? true,
    terminalAnswer,
    log: (m) => logs.push(m),
    lastAnswer: async () => {
      if (o.answer instanceof Error) throw o.answer
      return o.answer === undefined ? 'the answer' : o.answer
    }
  })
  return { feed, notifier, calls, logs, terminalAnswer }
}
const agt = (x: Record<string, unknown>) => ({ t: 'agent-terminal-state', id: AGT, state: 'waiting', prompt: null, alive: true, notify: false, name: 'Antigravity', cwd: '/w', slack: true, ...x })
const acp = (x: Record<string, unknown>) => ({ t: 'acp-session-state', id: ACP, status: 'idle', prompt: null, title: 'T', name: 'OpenCode', cwd: '/w', slack: true, ...x })
const flush = () => new Promise((r) => setTimeout(r, 0))

describe('the app-held Slack follows an agent terminal', () => {
  it('registers on the first push with slack, by title else name, then maps a needs-you and the end', () => {
    const { feed, calls } = setup()
    feed.agentTerminal(agt({}))
    feed.agentTerminal(agt({ notify: true, prompt: 'permission', title: 'Fix' }))
    feed.agentTerminal(agt({ state: 'working' }))
    feed.agentTerminal(agt({ alive: false }))
    expect(calls).toEqual([`register ${AGT} Antigravity /w`, `needs ${AGT}`, `ended ${AGT}`])
  })
  it('uses the push title when it has one', () => {
    const { feed, calls } = setup()
    feed.agentTerminal(agt({ title: 'Fix' }))
    expect(calls[0]).toBe(`register ${AGT} Fix /w`)
  })
  it('registers nothing for slack false or absent, and never tells a session it does not follow', () => {
    const { feed, calls } = setup()
    feed.agentTerminal(agt({ slack: false, notify: true }))
    feed.agentTerminal(agt({ slack: undefined, notify: true }))
    feed.agentTerminal(agt({ alive: false }))
    expect(calls).toEqual([])
  })
  it('follows a resume inside the end delay anew', () => {
    const { feed, calls } = setup()
    feed.agentTerminal(agt({}))
    feed.agentTerminal(agt({ alive: false }))
    feed.agentTerminal(agt({}))
    expect(calls).toEqual([`register ${AGT} Antigravity /w`, `ended ${AGT}`, `register ${AGT} Antigravity /w`])
  })
  it('does nothing when the app does not hold Slack', () => {
    const { feed, calls } = setup({ owns: false })
    feed.agentTerminal(agt({ notify: true }))
    feed.acpSession(acp({}))
    expect(calls).toEqual([])
  })
})

describe('the app-held Slack follows an agent chat', () => {
  it('registers, needs-you on a permission, turn end with the last answer on working to idle, ended', async () => {
    const { feed, calls } = setup()
    feed.acpSession(acp({ status: 'idle' }))
    feed.acpSession(acp({ status: 'working' }))
    feed.acpSession(acp({ status: 'waiting', prompt: 'permission' }))
    feed.acpSession(acp({ status: 'working' }))
    feed.acpSession(acp({ status: 'idle' }))
    await flush()
    feed.acpSession(acp({ status: 'ended' }))
    expect(calls).toEqual([`register ${ACP} T /w`, `needs ${ACP}`, `done ${ACP} the answer`, `ended ${ACP}`])
  })
  it('falls back to the name for an empty title, and posts the turn end without an excerpt when the read fails', async () => {
    const { feed, calls } = setup({ answer: new Error('no') })
    feed.acpSession(acp({ title: '', status: 'working' }))
    feed.acpSession(acp({ status: 'idle' }))
    await flush()
    expect(calls).toEqual([`register ${ACP} OpenCode /w`, `done ${ACP} null`])
  })
  it('registers nothing for slack false', () => {
    const { feed, calls } = setup()
    feed.acpSession(acp({ slack: false, status: 'working' }))
    feed.acpSession(acp({ slack: false, status: 'idle' }))
    expect(calls).toEqual([])
  })
  it('a checkpoint restart registers the new id (a new thread) and the old id ends on its own push', () => {
    const { feed, calls } = setup()
    feed.acpSession(acp({}))
    feed.acpSession(acp({ status: 'ended' }))
    feed.acpSession(acp({ id: ACP2, restartOf: ACP }))
    expect(calls).toEqual([`register ${ACP} T /w`, `ended ${ACP}`, `register ${ACP2} T /w`])
  })
  it('ignores a push that is not this one, and never throws', () => {
    const { feed, notifier, calls } = setup()
    notifier.registerAgent.mockImplementation(() => {
      throw new Error('boom')
    })
    expect(() => feed.acpSession(acp({}))).not.toThrow()
    expect(() => feed.acpSession(null)).not.toThrow()
    expect(() => feed.agentTerminal({ t: 'x' })).not.toThrow()
    expect(calls).toEqual([])
  })
})

// Release step 7, Task 1: the name a person gives a session is its thread's title, as a Claude session's rename is
describe('the app-held Slack names a session by the name a person gave it (release step 7, Task 1)', () => {
  it('follows a terminal and a chat by the name first; without one, by the title, else the name', () => {
    const { feed, calls } = setup()
    feed.agentTerminal(agt({ customTitle: '쿠폰 고치기', title: 'Fix' }))
    feed.acpSession(acp({ customTitle: '쿠폰 고치기' }))
    feed.agentTerminal(agt({ id: 'agt_ba9876543210', customTitle: null }))
    feed.acpSession(acp({ id: ACP2, customTitle: null }))
    expect(calls).toEqual([`register ${AGT} 쿠폰 고치기 /w`, `register ${ACP} 쿠폰 고치기 /w`, 'register agt_ba9876543210 Antigravity /w', `register ${ACP2} T /w`])
  })

  it("a rename moves a followed terminal's thread title once, a clear moves it back, and a push that says nothing of it moves nothing", () => {
    const { feed, calls } = setup()
    feed.agentTerminal(agt({ title: 'Fix', customTitle: null }))
    feed.agentTerminal(agt({ customTitle: '쿠폰 고치기' }))
    feed.agentTerminal(agt({ customTitle: '쿠폰 고치기' }))
    feed.agentTerminal(agt({}))
    feed.agentTerminal(agt({ customTitle: null }))
    expect(calls).toEqual([`register ${AGT} Fix /w`, `rename ${AGT} 쿠폰 고치기`, `rename ${AGT} Fix`])
  })

  it("a rename moves a followed chat's thread title once, and its repeated status posts nothing", () => {
    const { feed, calls } = setup()
    feed.acpSession(acp({ status: 'working', customTitle: null }))
    feed.acpSession(acp({ status: 'waiting', prompt: 'permission', customTitle: null }))
    // The Host tells the status it stands in again with the name: the card is the one already told of
    feed.acpSession(acp({ status: 'waiting', prompt: 'permission', customTitle: '쿠폰 고치기' }))
    feed.acpSession(acp({ status: 'working', customTitle: '쿠폰 고치기' }))
    feed.acpSession(acp({ status: 'waiting', prompt: 'permission', customTitle: '쿠폰 고치기' }))
    feed.acpSession(acp({ status: 'waiting', prompt: 'permission', customTitle: null }))
    expect(calls).toEqual([`register ${ACP} T /w`, `needs ${ACP}`, `rename ${ACP} 쿠폰 고치기`, `needs ${ACP}`, `rename ${ACP} T`])
  })

  it('a session it does not follow is not renamed', () => {
    const { feed, calls } = setup()
    feed.agentTerminal(agt({ slack: false, customTitle: '쿠폰 고치기' }))
    feed.acpSession(acp({ slack: false, customTitle: '쿠폰 고치기' }))
    expect(calls).toEqual([])
  })
})

describe('slackAgentDeliver: a Slack reply goes through the Host agent-send, never typed here', () => {
  const via = (answer: { status: number; body: unknown } | Error) => {
    const sent: unknown[] = []
    const deliver = slackAgentDeliver(
      hostAgentDriver(async (cmd, args) => {
        sent.push({ cmd, args })
        if (answer instanceof Error) throw answer
        return answer
      })
    )
    return { deliver, sent }
  }
  it('sends by slack and answers ok on 200', async () => {
    const { deliver, sent } = via({ status: 200, body: { ok: true } })
    expect(await deliver(AGT, 'hi')).toEqual({ ok: true })
    expect(sent).toEqual([{ cmd: 'agent-send', args: { id: AGT, text: 'hi', by: 'slack' } }])
  })
  it.each([
    [{ status: 404, body: { code: 'NOT_FOUND', error: 'x' } }, { ok: false, code: 'NOT_FOUND' }],
    [{ status: 409, body: { code: 'SESSION_ENDED', error: 'x' } }, { ok: false, code: 'ENDED' }],
    [{ status: 409, body: { code: 'SESSION_ENDED', error: 'x', details: { typed: true } } }, { ok: false, code: 'ENDED', typed: true }],
    [{ status: 400, body: { code: 'EMPTY_TEXT', error: 'x' } }, { ok: false, code: 'EMPTY' }],
    [{ status: 409, body: { code: 'AGENT_BUSY', error: 'x', details: { reason: 'working' } } }, { ok: false, code: 'BUSY', reason: 'working' }],
    [{ status: 409, body: { code: 'AGENT_BUSY', error: 'x', details: { reason: 'prompt', typed: true } } }, { ok: false, code: 'BUSY', reason: 'prompt', typed: true }],
    [{ status: 409, body: { code: 'AGENT_BUSY', error: 'x', details: { reason: 'weird' } } }, { ok: false, code: 'BUSY', reason: 'unknown' }],
    [{ status: 500, body: { code: 'WHAT', error: 'x' } }, { ok: false, code: 'BUSY', reason: 'unknown' }],
    [new Error('socket'), { ok: false, code: 'BUSY', reason: 'unknown' }]
  ])('maps %j', async (answer, expected) => {
    const { deliver } = via(answer as { status: number; body: unknown } | Error)
    expect(await deliver(AGT, 'hi')).toEqual(expected)
  })
})

describe('an app-held Slack reply to an agent thread', () => {
  it('goes to agent-send by slack and never to a pty write or a card answer', async () => {
    const sent: unknown[] = []
    const writes: unknown[] = []
    const answered: unknown[] = []
    const notes: string[] = []
    const driver = hostAgentDriver(async (cmd, args) => {
      sent.push({ cmd, args })
      return { status: 409, body: { code: 'AGENT_BUSY', error: 'busy', details: { reason: 'working' } } }
    })
    const deps = agentReplyDeps({ notifier: { isAgent: (id) => id === AGT }, driver })
    const inbox = new SlackInbox({
      channelId: 'C1',
      memberId: () => 'U1',
      lang: () => 'ko',
      resolveSession: () => AGT,
      write: (id, data) => (writes.push([id, data]), true),
      postNote: async (_ts, text) => void notes.push(text),
      isOwnMessage: () => false,
      log: () => {},
      isChat: () => true,
      pendingRequest: () => ({ id: 'a1', kind: 'approval', about: { tool: 'Bash', lines: ['x'] }, decisions: ['accept'] }),
      answerChat: async (...a) => void answered.push(a),
      ...deps
    })
    const listeners = new Map<string, (arg: never) => void>()
    const client: SocketClient = { on: (e, l) => listeners.set(e, l), start: async () => ({}), disconnect: async () => {} }
    await inbox.start(client)
    listeners.get('message')?.({ ack: async () => {}, event: { channel: 'C1', text: 'go on', thread_ts: 'T1', ts: '9.1', user: 'U1' } } as never)
    await flush()
    expect(sent).toEqual([{ cmd: 'agent-send', args: { id: AGT, text: 'go on', by: 'slack' } }])
    expect(writes).toEqual([])
    expect(answered).toEqual([])
    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain('입력하지 않았습니다')
  })
})

describe("the app-held Slack quotes an agent terminal's last answer (release step 6, Task 5)", () => {
  afterEach(() => {
    vi.useRealTimers()
  })
  const turnEnd = (x: Record<string, unknown> = {}) => agt({ notify: true, conversationId: 'ses_1', agentKind: 'opencode', ...x })

  it('reads through the injected reader with the push conversation and kind, after the wait, and quotes it', async () => {
    vi.useFakeTimers()
    const { feed, calls, terminalAnswer } = setup({ terminalAnswer: async () => '  the answer\n' })
    feed.agentTerminal(turnEnd())
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS - 1)
    expect(calls).toEqual([`register ${AGT} Antigravity /w`])
    expect(terminalAnswer).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(terminalAnswer).toHaveBeenCalledWith(AGT, { conversationId: 'ses_1', agentKind: 'opencode' })
    expect(calls).toEqual([`register ${AGT} Antigravity /w`, `done ${AGT} the answer`])
  })

  it('posts the turn end with no quote when the push names no conversation (nothing is read), or the read is empty or fails, logging a failure once', async () => {
    vi.useFakeTimers()
    const none = setup({ terminalAnswer: async () => 'x' })
    none.feed.agentTerminal(agt({ notify: true }))
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS)
    expect(none.terminalAnswer).not.toHaveBeenCalled()
    expect(none.calls).toEqual([`register ${AGT} Antigravity /w`, `done ${AGT} null`])
    for (const [terminalAnswer, logged] of [[async () => '  ', 0], [async () => Promise.reject(new Error('locked')), 1]] as const) {
      const h = setup({ terminalAnswer })
      h.feed.agentTerminal(turnEnd())
      await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS)
      expect(h.calls).toEqual([`register ${AGT} Antigravity /w`, `done ${AGT} null`])
      expect(h.logs.filter((l) => l.includes(AGT))).toHaveLength(logged)
    }
  })

  it('reads with the conversation a push names after the turn end, as the wait fires (agy reports it late)', async () => {
    vi.useFakeTimers()
    const { feed, calls, terminalAnswer } = setup({ terminalAnswer: async () => 'late answer' })
    feed.agentTerminal(agt({ notify: true, agentKind: 'antigravity' }))
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS / 2)
    feed.agentTerminal(agt({ conversationId: 'conv-1', agentKind: 'antigravity' }))
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS)
    expect(terminalAnswer).toHaveBeenCalledWith(AGT, { conversationId: 'conv-1', agentKind: 'antigravity' })
    expect(calls).toEqual([`register ${AGT} Antigravity /w`, `done ${AGT} late answer`])
  })

  it('reads a Copilot’s as the others’', async () => {
    vi.useFakeTimers()
    const { feed, terminalAnswer } = setup({ terminalAnswer: async () => 'the answer' })
    feed.agentTerminal(turnEnd({ conversationId: 'c-1', agentKind: 'copilot' }))
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS)
    expect(terminalAnswer).toHaveBeenCalledWith(AGT, { conversationId: 'c-1', agentKind: 'copilot' })
  })

  it('posts once, with no quote and no read, when no push named a conversation by the time the wait fires', async () => {
    vi.useFakeTimers()
    const { feed, calls, terminalAnswer } = setup({ terminalAnswer: async () => 'x' })
    feed.agentTerminal(agt({ notify: true }))
    feed.agentTerminal(agt({ state: 'working' }))
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS * 2)
    expect(terminalAnswer).not.toHaveBeenCalled()
    expect(calls).toEqual([`register ${AGT} Antigravity /w`, `done ${AGT} null`])
  })

  it('a needs-you is told at once', async () => {
    vi.useFakeTimers()
    const { feed, calls, terminalAnswer } = setup({ terminalAnswer: async () => 'x' })
    feed.agentTerminal(turnEnd({ prompt: 'permission' }))
    expect(calls).toEqual([`register ${AGT} Antigravity /w`, `needs ${AGT}`])
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS * 2)
    expect(terminalAnswer).not.toHaveBeenCalled()
  })

  it('posts no turn end for a session that ended during the wait, or once the feed is disposed', async () => {
    vi.useFakeTimers()
    const a = setup({ terminalAnswer: async () => 'x' })
    a.feed.agentTerminal(turnEnd())
    a.feed.agentTerminal(agt({ alive: false }))
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS * 2)
    expect(a.calls).toEqual([`register ${AGT} Antigravity /w`, `ended ${AGT}`])
    const b = setup({ terminalAnswer: async () => 'x' })
    b.feed.agentTerminal(turnEnd())
    b.feed.dispose()
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS * 2)
    expect(b.calls).toEqual([`register ${AGT} Antigravity /w`])
  })

  it('a second turn end during the wait posts once for each, never twice for one', async () => {
    vi.useFakeTimers()
    let n = 0
    const { feed, calls } = setup({ terminalAnswer: async () => `answer ${++n}` })
    feed.agentTerminal(turnEnd())
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS / 2)
    feed.agentTerminal(turnEnd())
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS * 2)
    expect(calls).toEqual([`register ${AGT} Antigravity /w`, `done ${AGT} answer 1`, `done ${AGT} answer 2`])
  })

  it('posts nothing when the app no longer holds Slack at the end of the wait', async () => {
    vi.useFakeTimers()
    let owns = true
    const calls: string[] = []
    const held = new Set<string>()
    const feed = createSlackAgentFeed({
      notifier: {
        registerAgent: (a) => void held.add(a.id),
        onAgentNeedsYou: () => {},
        onAgentTurnDone: (id, x) => void calls.push(`done ${id} ${x}`),
        onAgentEnded: () => {},
        rename: () => {},
        isAgent: (id) => held.has(id)
      },
      owns: () => owns,
      lastAnswer: async () => null,
      terminalAnswer: async () => 'x'
    })
    feed.agentTerminal(turnEnd())
    owns = false
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS * 2)
    expect(calls).toEqual([])
  })
})
