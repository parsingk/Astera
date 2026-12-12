import { describe, it, expect, vi, afterEach } from 'vitest'
import { createHostSlackAgentSessions, TURN_ANSWER_DELAY_MS } from './slackAgentSessions'
import type { AgentTerminalSignal, HostSession } from '../core/orchestration/command'
import type { AcpSessionSignal } from './acpSessions'
import type { AcpSessionRecord } from '../core/acpSessions/registry'
import type { NotedThread } from '../core/slack/threadNote'
import type { ChatTurn } from '../core/sessions/chatRead'

const T: NotedThread = { ts: 'old.1', channel: 'C1' }

const termRow = (id: string, o: Partial<HostSession> = {}): HostSession => ({
  id,
  kind: 'terminal',
  title: null,
  accountId: null,
  cwd: 'D:/a',
  alive: true,
  state: 'unknown',
  agent: { id: 'opencode', instanceId: 'ext_1', name: 'OpenCode', adapter: 'pty' },
  slack: true,
  ...o
})

const acpRec = (id: string, o: Partial<AcpSessionRecord> = {}): AcpSessionRecord =>
  ({
    schemaVersion: 1,
    id,
    title: null,
    cwd: 'D:/c',
    agent: { id: 'antigravity', instanceId: 'ext_2', name: 'Antigravity', adapter: 'acp' },
    lifecycle: 'ready',
    slack: true,
    ...o
  }) as AcpSessionRecord

function fakeTerminals(rows: HostSession[], answer: (id: string) => Promise<string | null> = async () => null) {
  const listeners = new Set<(id: string, s: AgentTerminalSignal) => void>()
  const threads: Array<[string, NotedThread | null]> = []
  return {
    rows,
    threads,
    listeners,
    lastAnswer: vi.fn(answer),
    subscribe: (cb: (id: string, s: AgentTerminalSignal) => void) => {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    },
    list: () => rows.map((r) => ({ ...r })),
    setSlackThread: (id: string, t: NotedThread | null) => {
      threads.push([id, t])
    },
    tell: (id: string, s: Partial<AgentTerminalSignal>) => {
      for (const cb of [...listeners]) cb(id, { state: 'waiting', prompt: null, alive: true, notify: false, ...s })
    }
  }
}

function fakeAcp(records: AcpSessionRecord[], live: string[], turns: ChatTurn[] | (() => Promise<ChatTurn[]>) = []) {
  const listeners = new Set<(id: string, s: AcpSessionSignal) => void>()
  const threads: Array<[string, NotedThread | null]> = []
  return {
    records,
    threads,
    listeners,
    subscribe: (cb: (id: string, s: AcpSessionSignal) => void) => {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    },
    live_: live,
    chatTurns: vi.fn(async (_id: string, _last: number) => (typeof turns === 'function' ? turns() : turns)),
    setSlackThread: (id: string, t: NotedThread | null) => {
      threads.push([id, t])
    },
    recordOf: (id: string) => records.find((r) => r.id === id) ?? null,
    tell: (id: string, s: AcpSessionSignal) => {
      for (const cb of [...listeners]) cb(id, s)
    }
  }
}
/** The manager's `live()` over the fake's live ids. */
const withLive = (a: ReturnType<typeof fakeAcp>) => ({
  ...a,
  live: () => a.live_.map((id) => ({ id, cwd: a.recordOf(id)?.cwd ?? '', title: id }))
})

/** What the notifier was told, in order; a session it follows stays followed until `expire` (the exit delay's end). */
function fakeNotifier(o: { transport?: boolean } = {}) {
  const calls: unknown[][] = []
  const followed = new Set<string>()
  return {
    calls,
    hasTransport: () => o.transport !== false,
    expire: (id: string) => followed.delete(id),
    registerAgent: (a: { id: string; title: string; cwd: string }, opts?: { thread?: NotedThread | null }) => {
      followed.add(a.id)
      calls.push(['register', a, opts?.thread ?? null])
    },
    onAgentNeedsYou: (id: string) => calls.push(['needs-you', id]),
    onAgentTurnDone: (id: string, excerpt: string | null) => calls.push(['turn-done', id, excerpt]),
    onAgentEnded: (id: string) => calls.push(['ended', id]),
    rename: (id: string, title: string) => calls.push(['rename', id, title]),
    isAgent: (id: string) => followed.has(id)
  }
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

function rig(o: { rows?: HostSession[]; records?: AcpSessionRecord[]; live?: string[]; turns?: ChatTurn[] | (() => Promise<ChatTurn[]>); answer?: (id: string) => Promise<string | null>; transport?: boolean } = {}) {
  const terms = fakeTerminals(o.rows ?? [], o.answer)
  const acp = withLive(fakeAcp(o.records ?? [], o.live ?? [], o.turns))
  const notifier = fakeNotifier({ transport: o.transport })
  const logs: string[] = []
  const feed = createHostSlackAgentSessions({ notifier, agentTerminals: () => terms, acp: () => acp, log: (m) => logs.push(m) })
  return { feed, terms, acp, notifier, logs }
}

describe('the Host Slack feed of agent sessions (release step 5, Task 5)', () => {
  // The Task 4 carry: a checkpoint restart copies `slack` and the thread to the new record, and the old, closed one keeps
  // both. Only a session that runs gets a feed.
  it('follows at start only the live sessions with Slack: a closed record a restart replaced gets nothing', () => {
    const h = rig({
      rows: [termRow('agt_live', { slackThread: T }), termRow('agt_ended', { alive: false, slackThread: T }), termRow('agt_quiet', { slack: false })],
      records: [acpRec('acp_old', { lifecycle: 'closed', slackThread: T }), acpRec('acp_new', { restartOf: 'acp_old', slackThread: T, title: 'Fix login' }), acpRec('acp_plain', { slack: undefined })],
      live: ['acp_new', 'acp_plain']
    })
    expect(h.notifier.calls).toEqual([
      ['register', { id: 'agt_live', title: 'OpenCode', cwd: 'D:/a' }, T],
      ['register', { id: 'acp_new', title: 'Fix login', cwd: 'D:/c' }, T]
    ])
    // The replaced session's own end says nothing in the thread the new one carries on
    h.acp.tell('acp_old', { type: 'ended' })
    h.terms.tell('agt_ended', { alive: false, state: 'unknown' })
    expect(h.notifier.calls).toHaveLength(2)
  })

  it('a session made after the start is followed on its first word, and one without Slack never is', () => {
    const h = rig()
    h.terms.rows.push(termRow('agt_1', { title: 'Build' }), termRow('agt_2', { slack: false }))
    h.acp.records.push(acpRec('acp_1'))
    h.terms.tell('agt_1', { state: 'working' })
    h.terms.tell('agt_2', { state: 'working' })
    h.terms.tell('agt_3', { state: 'working' })
    h.acp.tell('acp_1', { type: 'status', status: 'idle' })
    expect(h.notifier.calls).toEqual([
      ['register', { id: 'agt_1', title: 'Build', cwd: 'D:/a' }, null],
      ['register', { id: 'acp_1', title: 'Antigravity', cwd: 'D:/c' }, null]
    ])
  })

  // r5-facts §4: `notify && prompt===null` is a turn end, `notify && prompt!==null` a needs-you; a change nobody is told
  // of (the first state, a repeat) says nothing.
  it('maps an agent terminal signal: needs-you, nothing for a quiet change, ended', () => {
    const h = rig({ rows: [termRow('agt_1')] })
    h.terms.tell('agt_1', { state: 'working' })
    h.terms.tell('agt_1', { state: 'waiting', prompt: 'permission', notify: true })
    h.terms.tell('agt_1', { state: 'waiting', prompt: 'question', notify: true })
    h.terms.tell('agt_1', { alive: false, state: 'unknown' })
    expect(h.notifier.calls.slice(1)).toEqual([['needs-you', 'agt_1'], ['needs-you', 'agt_1'], ['ended', 'agt_1']])
  })

  // ACP: working→idle is a turn end, read from its journal (chatTurns); waiting with a permission card is a needs-you.
  it('maps an agent chat signal: a card is a needs-you, working→idle a turn end with the last answer', async () => {
    const h = rig({ records: [acpRec('acp_1')], live: ['acp_1'], turns: [{ role: 'assistant', text: '  done: 3 files\n', tools: [] }] })
    h.acp.tell('acp_1', { type: 'status', status: 'idle' })
    h.acp.tell('acp_1', { type: 'status', status: 'working' })
    h.acp.tell('acp_1', { type: 'status', status: 'waiting', prompt: 'permission' })
    h.acp.tell('acp_1', { type: 'status', status: 'working' })
    h.acp.tell('acp_1', { type: 'status', status: 'idle' })
    await flush()
    h.acp.tell('acp_1', { type: 'ended' })
    expect(h.notifier.calls.slice(1)).toEqual([['needs-you', 'acp_1'], ['turn-done', 'acp_1', 'done: 3 files'], ['ended', 'acp_1']])
    expect(h.acp.chatTurns).toHaveBeenCalledTimes(1)
    expect(h.acp.chatTurns).toHaveBeenCalledWith('acp_1', 1)
  })

  it('a turn whose last turn is not an answer, or whose answer cannot be read, still posts its end', async () => {
    const quiet = rig({ records: [acpRec('acp_1')], live: ['acp_1'], turns: [{ role: 'user', text: 'hi', tools: [] }] })
    const broken = rig({ records: [acpRec('acp_1')], live: ['acp_1'], turns: async () => { throw new Error('EBUSY') } })
    for (const h of [quiet, broken]) {
      h.acp.tell('acp_1', { type: 'status', status: 'working' })
      h.acp.tell('acp_1', { type: 'status', status: 'idle' })
      await flush()
      expect(h.notifier.calls.slice(1)).toEqual([['turn-done', 'acp_1', null]])
    }
    expect(broken.logs.join('\n')).toMatch(/last answer of acp_1 could not be read/)
  })

  // An agent terminal resumed (S5b) or an agent chat resumed natively keeps its id: it is followed again, in its thread.
  it('an ended session started again is followed again, also inside the exit delay', () => {
    const h = rig({ rows: [termRow('agt_1', { slackThread: T })] })
    h.terms.tell('agt_1', { alive: false, state: 'unknown' })
    h.terms.tell('agt_1', { alive: true, state: 'unknown' })
    h.terms.tell('agt_1', { alive: false, state: 'unknown' })
    h.notifier.expire('agt_1')
    h.terms.tell('agt_1', { alive: true, state: 'unknown' })
    expect(h.notifier.calls.map((c) => c[0])).toEqual(['register', 'ended', 'register', 'ended', 'register'])
  })

  // The tick's net: an agent terminal with no status source says nothing until it ends.
  it('reconcile follows a live session with Slack that has said nothing since its start', () => {
    const h = rig()
    h.terms.rows.push(termRow('agt_1'), termRow('agt_2', { alive: false }))
    h.acp.records.push(acpRec('acp_1'), acpRec('acp_2', { lifecycle: 'closed' }))
    h.acp.live_.push('acp_1')
    h.feed.reconcile()
    h.feed.reconcile()
    expect(h.notifier.calls.map((c) => [c[0], (c[1] as { id: string }).id])).toEqual([['register', 'agt_1'], ['register', 'acp_1']])
  })

  // The chat's process can outlive its lifecycle's end: `live()` still lists it, and the net must not follow it anew,
  // which would drop the pending "session ended" post (the notifier's end delay still holds the session).
  it('reconcile does not follow again an agent chat told ended that live() still lists', () => {
    const h = rig({ records: [acpRec('acp_1')], live: ['acp_1'] })
    h.acp.tell('acp_1', { type: 'ended' })
    h.feed.reconcile()
    expect(h.notifier.calls.map((c) => c[0])).toEqual(['register', 'ended'])
    h.acp.tell('acp_1', { type: 'status', status: 'idle' })
    expect(h.notifier.calls.map((c) => c[0])).toEqual(['register', 'ended', 'register'])
  })

  // The notifier's `remember`: a followed session's thread goes into its own record, by the manager that holds it.
  it('notes a thread into the record of the manager that holds the session, and answers false for one it does not follow', () => {
    const h = rig({ rows: [termRow('agt_1')], records: [acpRec('acp_1')], live: ['acp_1'] })
    expect(h.feed.noteThread('agt_1', T)).toBe(true)
    expect(h.feed.noteThread('acp_1', null)).toBe(true)
    expect(h.feed.noteThread('s-1', T)).toBe(false)
    expect(h.terms.threads).toEqual([['agt_1', T]])
    expect(h.acp.threads).toEqual([['acp_1', null]])
  })

  it('a manager not built yet is logged, not thrown; dispose unsubscribes', () => {
    const logs: string[] = []
    const notifier = fakeNotifier()
    const none = createHostSlackAgentSessions({
      notifier,
      agentTerminals: () => {
        throw new ReferenceError('Cannot access agentTerminals before initialization')
      },
      acp: () => null,
      log: (m) => logs.push(m)
    })
    expect(() => none.reconcile()).not.toThrow()
    expect(logs.join('\n')).toMatch(/agent terminals could not be read/)
    const h = rig({ rows: [termRow('agt_1')] })
    expect(h.terms.listeners.size).toBe(1)
    expect(h.acp.listeners.size).toBe(1)
    h.feed.dispose()
    expect(h.terms.listeners.size).toBe(0)
    expect(h.acp.listeners.size).toBe(0)
  })

  it('a notifier that throws inside a manager signal is logged, never thrown into the manager', () => {
    const h = rig({ rows: [termRow('agt_1')] })
    h.notifier.onAgentNeedsYou = () => {
      throw new Error('boom')
    }
    expect(() => h.terms.tell('agt_1', { prompt: 'permission', notify: true })).not.toThrow()
    expect(h.logs.join('\n')).toMatch(/boom/)
  })
})

// Release step 7, Task 1: the name a person gives a session is its thread's title, as a Claude session's rename is
describe('the Host Slack feed names a session by the name a person gave it (release step 7, Task 1)', () => {
  it('follows a session by its name first, else its title, else its agent', () => {
    const h = rig({
      rows: [termRow('agt_1', { title: 'Start', customTitle: '쿠폰 고치기' }), termRow('agt_2', { title: 'Build' }), termRow('agt_3')],
      records: [acpRec('acp_1', { title: 'Start', customTitle: '쿠폰 고치기' }), acpRec('acp_2', { title: 'Fix login' }), acpRec('acp_3')],
      live: ['acp_1', 'acp_2', 'acp_3']
    })
    expect(h.notifier.calls.map((c) => (c[1] as { title: string }).title)).toEqual(['쿠폰 고치기', 'Build', 'OpenCode', '쿠폰 고치기', 'Fix login', 'Antigravity'])
  })

  it("a rename moves a followed terminal's thread title once, and a clear moves it back", () => {
    const h = rig({ rows: [termRow('agt_1', { title: 'Start' })] })
    h.terms.rows[0] = termRow('agt_1', { title: '쿠폰 고치기', customTitle: '쿠폰 고치기' })
    h.terms.tell('agt_1', { state: 'working' })
    h.terms.tell('agt_1', { state: 'waiting', prompt: null })
    h.terms.rows[0] = termRow('agt_1', { title: 'Start' })
    h.terms.tell('agt_1', { state: 'working' })
    expect(h.notifier.calls.slice(1)).toEqual([
      ['rename', 'agt_1', '쿠폰 고치기'],
      ['rename', 'agt_1', 'Start']
    ])
  })

  it("a rename moves a followed chat's thread title once, and its repeated status posts nothing", () => {
    const h = rig({ records: [acpRec('acp_1')], live: ['acp_1'] })
    h.acp.tell('acp_1', { type: 'status', status: 'working' })
    h.acp.tell('acp_1', { type: 'status', status: 'waiting', prompt: 'permission' })
    h.acp.records[0] = acpRec('acp_1', { customTitle: '쿠폰 고치기' })
    // The manager tells the status it stands in again with the name: the card is the one already told of
    h.acp.tell('acp_1', { type: 'status', status: 'waiting', prompt: 'permission' })
    h.acp.tell('acp_1', { type: 'status', status: 'working' })
    h.acp.tell('acp_1', { type: 'status', status: 'waiting', prompt: 'permission' })
    expect(h.notifier.calls.slice(1)).toEqual([
      ['needs-you', 'acp_1'],
      ['rename', 'acp_1', '쿠폰 고치기'],
      ['needs-you', 'acp_1']
    ])
  })

  it('a session it does not follow is not renamed', () => {
    const h = rig({ rows: [termRow('agt_1', { slack: false, customTitle: '쿠폰 고치기' })], records: [acpRec('acp_1', { slack: undefined, customTitle: '쿠폰 고치기' })] })
    h.terms.tell('agt_1', { state: 'working' })
    h.acp.tell('acp_1', { type: 'status', status: 'idle' })
    expect(h.notifier.calls).toEqual([])
  })
})

describe("a terminal's turn end quotes its last answer (release step 6, Task 5)", () => {
  afterEach(() => {
    vi.useRealTimers()
  })
  const turnEnd = { state: 'waiting', prompt: null, notify: true } as const
  const done = (h: ReturnType<typeof rig>) => h.notifier.calls.filter((c) => c[0] === 'turn-done')

  it('waits for the agent to write its answer, then posts the turn end with it, read once', async () => {
    vi.useFakeTimers()
    const h = rig({ rows: [termRow('agt_1')], answer: async () => '  all done\n' })
    h.terms.tell('agt_1', turnEnd)
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS - 1)
    expect(done(h)).toEqual([])
    expect(h.terms.lastAnswer).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(done(h)).toEqual([['turn-done', 'agt_1', 'all done']])
    expect(h.terms.lastAnswer).toHaveBeenCalledTimes(1)
    expect(h.terms.lastAnswer).toHaveBeenCalledWith('agt_1')
  })

  it('posts the turn end with no quote, and logs once, when the read resolves null, is empty, or rejects', async () => {
    vi.useFakeTimers()
    for (const [answer, logged] of [[async () => null, 0], [async () => '  ', 0], [async () => Promise.reject(new Error('db locked')), 1]] as const) {
      const h = rig({ rows: [termRow('agt_1')], answer })
      h.terms.tell('agt_1', turnEnd)
      await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS)
      expect(done(h)).toEqual([['turn-done', 'agt_1', null]])
      expect(h.logs.filter((l) => /last answer of agt_1/.test(l))).toHaveLength(logged)
    }
  })

  // The app holds Slack, or Slack is off: nothing would be posted, so the agent's store is not copied for it
  it('neither waits nor reads the store for a turn end when the notifier has no transport', async () => {
    vi.useFakeTimers()
    const h = rig({ rows: [termRow('agt_1')], answer: async () => 'x', transport: false })
    h.terms.tell('agt_1', turnEnd)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS * 2)
    expect(h.terms.lastAnswer).not.toHaveBeenCalled()
    expect(done(h)).toEqual([])
  })

  it('tells a needs-you at once, with no wait and no read', async () => {
    vi.useFakeTimers()
    const h = rig({ rows: [termRow('agt_1')], answer: async () => 'x' })
    h.terms.tell('agt_1', { state: 'waiting', prompt: 'permission', notify: true })
    expect(h.notifier.calls.slice(1)).toEqual([['needs-you', 'agt_1']])
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS * 2)
    expect(done(h)).toEqual([])
    expect(h.terms.lastAnswer).not.toHaveBeenCalled()
  })

  it('posts no turn end for a session that ended during the wait', async () => {
    vi.useFakeTimers()
    const h = rig({ rows: [termRow('agt_1')], answer: async () => 'x' })
    h.terms.tell('agt_1', turnEnd)
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS / 2)
    h.terms.tell('agt_1', { alive: false, state: 'unknown' })
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS * 2)
    expect(done(h)).toEqual([])
    expect(h.notifier.calls.slice(1)).toEqual([['ended', 'agt_1']])
  })

  it('posts no turn end for a session that ended while its answer was being read', async () => {
    vi.useFakeTimers()
    let release: (v: string) => void = () => {}
    const h = rig({ rows: [termRow('agt_1')], answer: () => new Promise<string>((r) => (release = r)) })
    h.terms.tell('agt_1', turnEnd)
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS)
    h.terms.tell('agt_1', { alive: false, state: 'unknown' })
    release('late')
    await vi.advanceTimersByTimeAsync(0)
    expect(done(h)).toEqual([])
  })

  it('posts no turn end once the feed is disposed during the wait', async () => {
    vi.useFakeTimers()
    const h = rig({ rows: [termRow('agt_1')], answer: async () => 'x' })
    h.terms.tell('agt_1', turnEnd)
    h.feed.dispose()
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS * 2)
    expect(done(h)).toEqual([])
    expect(h.terms.lastAnswer).not.toHaveBeenCalled()
  })

  it('a second turn end during the wait posts once for each turn end, never twice for one', async () => {
    vi.useFakeTimers()
    let n = 0
    const h = rig({ rows: [termRow('agt_1')], answer: async () => `answer ${++n}` })
    h.terms.tell('agt_1', turnEnd)
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS / 2)
    h.terms.tell('agt_1', turnEnd)
    await vi.advanceTimersByTimeAsync(TURN_ANSWER_DELAY_MS * 2)
    expect(done(h)).toEqual([['turn-done', 'agt_1', 'answer 1'], ['turn-done', 'agt_1', 'answer 2']])
  })
})
