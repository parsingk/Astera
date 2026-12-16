import { describe, it, expect } from 'vitest'
import { attachAgentTerminalPush } from './agentTerminalPush'
import { HOST_YIELD_AGENT_TERMINALS, type HostMessage } from '../core/host/protocol'
import type { AgentTerminalSignal, AgentTerminalsPort, HostSession } from '../core/orchestration/command'

const row = (id: string, alive: boolean, slack?: boolean): HostSession => ({
  id,
  kind: 'terminal',
  title: null,
  accountId: null,
  cwd: 'D:/p',
  alive,
  state: 'unknown',
  agent: { id: 'google-antigravity', instanceId: 'ext_1', name: 'Antigravity', adapter: 'pty' },
  ...(slack !== undefined ? { slack } : {})
})

/** The manager's three members the push reads, over a fixed list of sessions and their turns. */
const fakeTerminals = (
  turns: Record<string, { alive: boolean; state: 'working' | 'waiting' | 'unknown'; prompt: 'permission' | 'question' | null; slack?: boolean }>,
  records: Record<string, { preset?: string; conversationId?: string; customTitle?: string }> = {}
) => {
  let cb: ((id: string, s: AgentTerminalSignal) => void) | null = null
  let unsubscribed = 0
  const terminals: Pick<AgentTerminalsPort, 'subscribe' | 'list' | 'turnOf' | 'record'> = {
    subscribe: (f) => {
      cb = f
      return () => {
        cb = null
        unsubscribed += 1
      }
    },
    list: () => Object.entries(turns).map(([id, t]) => row(id, t.alive, t.slack)),
    turnOf: (id) => turns[id] ?? null,
    record: (id) => records[id]
  }
  return { terminals, tell: (id: string, s: AgentTerminalSignal) => cb?.(id, s), unsubscribed: () => unsubscribed }
}

describe('the agent terminal state push (S5b Task 8)', () => {
  // An older app has no use for an agent terminal's state (it holds none), and this message is one it never asked for.
  it('tells each signal to the apps that yield agent-terminals, and to no other', () => {
    const f = fakeTerminals({})
    const sent: Array<{ m: HostMessage; older: boolean; current: boolean }> = []
    const push = attachAgentTerminalPush({
      terminals: f.terminals,
      broadcast: (m, to) =>
        sent.push({
          m,
          older: to?.(new Set(['worktrees', 'rolling']), new Set()) ?? true,
          current: to?.(new Set(['worktrees', HOST_YIELD_AGENT_TERMINALS]), new Set()) ?? true
        })
    })
    f.tell('agt_0123456789ab', { state: 'working', prompt: null, alive: true, notify: false })
    f.tell('agt_0123456789ab', { state: 'waiting', prompt: 'permission', alive: true, notify: true, title: '이슈 #4 고치는 중' })
    f.tell('agt_0123456789ab', { state: 'unknown', prompt: null, alive: false, notify: false })
    expect(sent).toEqual([
      { m: { t: 'agent-terminal-state', id: 'agt_0123456789ab', state: 'working', prompt: null, alive: true, notify: false }, older: false, current: true },
      {
        m: { t: 'agent-terminal-state', id: 'agt_0123456789ab', state: 'waiting', prompt: 'permission', alive: true, notify: true, title: '이슈 #4 고치는 중' },
        older: false,
        current: true
      },
      { m: { t: 'agent-terminal-state', id: 'agt_0123456789ab', state: 'unknown', prompt: null, alive: false, notify: false }, older: false, current: true }
    ])
    push.dispose()
    expect(f.unsubscribed()).toBe(1)
    f.tell('agt_0123456789ab', { state: 'working', prompt: null, alive: true, notify: false })
    expect(sent).toHaveLength(3)
  })

  // On a (re)connect the app learns where each session stands right after its hello: what it missed while it was away is
  // the state now, never a notification.
  it('tells a yielding app every session where it stands right after its hello, none as a notification', () => {
    const f = fakeTerminals({
      agt_aaaaaaaaaaaa: { alive: true, state: 'waiting', prompt: 'question' },
      agt_bbbbbbbbbbbb: { alive: false, state: 'unknown', prompt: null }
    })
    const push = attachAgentTerminalPush({ terminals: f.terminals, broadcast: () => {} })
    const told: HostMessage[] = []
    push.greeted((m) => told.push(m), new Set(['worktrees', HOST_YIELD_AGENT_TERMINALS]))
    expect(told).toEqual([
      { t: 'agent-terminal-state', id: 'agt_aaaaaaaaaaaa', state: 'waiting', prompt: 'question', alive: true, name: 'Antigravity', cwd: 'D:/p', slack: false, notify: false },
      { t: 'agent-terminal-state', id: 'agt_bbbbbbbbbbbb', state: 'unknown', prompt: null, alive: false, name: 'Antigravity', cwd: 'D:/p', slack: false, notify: false }
    ])
    const older: HostMessage[] = []
    push.greeted((m) => older.push(m), new Set(['worktrees', 'rolling']))
    expect(older).toEqual([])
  })

  // The app's scheduler and Slack feed need the session's name, folder and Slack choice with every state.
  it('carries the session name, folder and Slack choice, from its row, on each signal and in the greeting', () => {
    const f = fakeTerminals({ agt_0123456789ab: { alive: true, state: 'working', prompt: null, slack: true } })
    const sent: HostMessage[] = []
    const push = attachAgentTerminalPush({ terminals: f.terminals, broadcast: (m) => sent.push(m) })
    f.tell('agt_0123456789ab', { state: 'waiting', prompt: null, alive: true, notify: true })
    expect(sent).toEqual([
      { t: 'agent-terminal-state', id: 'agt_0123456789ab', state: 'waiting', prompt: null, alive: true, name: 'Antigravity', cwd: 'D:/p', slack: true, notify: true }
    ])
    const told: HostMessage[] = []
    push.greeted((m) => told.push(m), new Set([HOST_YIELD_AGENT_TERMINALS]))
    expect(told).toEqual([
      { t: 'agent-terminal-state', id: 'agt_0123456789ab', state: 'working', prompt: null, alive: true, name: 'Antigravity', cwd: 'D:/p', slack: true, notify: false }
    ])
  })

  // The app's own Slack reads the terminal's last answer itself (release step 6, Task 5): it needs which conversation, of which agent.
  it("carries the session's conversation and its agent's kind when its record has them, on each signal and in the greeting", () => {
    const f = fakeTerminals(
      { agt_0123456789ab: { alive: true, state: 'working', prompt: null }, agt_ba9876543210: { alive: true, state: 'working', prompt: null } },
      { agt_0123456789ab: { preset: 'opencode', conversationId: 'ses_1' }, agt_ba9876543210: { preset: 'antigravity' } }
    )
    const sent: HostMessage[] = []
    const push = attachAgentTerminalPush({ terminals: f.terminals, broadcast: (m) => sent.push(m) })
    f.tell('agt_0123456789ab', { state: 'waiting', prompt: null, alive: true, notify: true })
    f.tell('agt_ba9876543210', { state: 'waiting', prompt: null, alive: true, notify: true })
    expect(sent).toEqual([
      expect.objectContaining({ id: 'agt_0123456789ab', conversationId: 'ses_1', agentKind: 'opencode' }),
      expect.objectContaining({ id: 'agt_ba9876543210', agentKind: 'antigravity' })
    ])
    expect(sent[1]).not.toHaveProperty('conversationId')
    const c = fakeTerminals({ agt_0123456789ab: { alive: true, state: 'working', prompt: null } }, { agt_0123456789ab: { preset: 'copilot', conversationId: 'c-1' } })
    const other = attachAgentTerminalPush({ terminals: c.terminals, broadcast: (m) => sent.push(m) })
    c.tell('agt_0123456789ab', { state: 'waiting', prompt: null, alive: true, notify: true })
    expect(sent[2]).toMatchObject({ conversationId: 'c-1', agentKind: 'copilot' })
    expect(other).toBeDefined()
    const told: HostMessage[] = []
    push.greeted((m) => told.push(m), new Set([HOST_YIELD_AGENT_TERMINALS]))
    expect(told[0]).toMatchObject({ id: 'agt_0123456789ab', conversationId: 'ses_1', agentKind: 'opencode', notify: false })
  })

  // Release step 7: the name a person gave the session rides on every state, null when it has none, so the app's tab, its
  // notification and its own Slack follow a rename, and a clear
  it("carries the person's name for the session from its record, null when it has none, on each signal and in the greeting", () => {
    const f = fakeTerminals(
      { agt_0123456789ab: { alive: true, state: 'working', prompt: null }, agt_ba9876543210: { alive: true, state: 'working', prompt: null } },
      { agt_0123456789ab: { preset: 'antigravity', customTitle: '쿠폰 고치기' }, agt_ba9876543210: { preset: 'opencode' } }
    )
    const sent: HostMessage[] = []
    const push = attachAgentTerminalPush({ terminals: f.terminals, broadcast: (m) => sent.push(m) })
    f.tell('agt_0123456789ab', { state: 'working', prompt: null, alive: true, notify: false })
    f.tell('agt_ba9876543210', { state: 'working', prompt: null, alive: true, notify: false })
    // A session the manager no longer holds has no record to read it from: nothing is said of it
    f.tell('agt_ffffffffffff', { state: 'unknown', prompt: null, alive: false, notify: false })
    expect(sent[0]).toMatchObject({ id: 'agt_0123456789ab', customTitle: '쿠폰 고치기' })
    expect(sent[1]).toMatchObject({ id: 'agt_ba9876543210', customTitle: null })
    expect(sent[2]).not.toHaveProperty('customTitle')
    const told: HostMessage[] = []
    push.greeted((m) => told.push(m), new Set([HOST_YIELD_AGENT_TERMINALS]))
    expect(told).toEqual([expect.objectContaining({ id: 'agt_0123456789ab', customTitle: '쿠폰 고치기' }), expect.objectContaining({ id: 'agt_ba9876543210', customTitle: null })])
  })

  // Task 12 real run, check 3: the app's tab names the profile an OpenCode session runs on (the status bar's profile side),
  // and a resume from anywhere changes it. Every state of an OpenCode session carries the row's profile, null for none, so a
  // tab follows a resume it did not make; an Antigravity session has no profile to say
  it("carries an OpenCode session's model profile from its row, null for none; an Antigravity session's says nothing of it", () => {
    const binding = {
      profileId: 'mp_0123456789ab',
      revision: 2,
      name: 'GPT OSS',
      modelProviderId: 'ollama',
      modelId: 'qwen3:4b',
      baseUrl: 'http://127.0.0.1:11434',
      runtimeId: 'local',
      billingKind: 'local' as const,
      authKind: 'local-no-auth' as const
    }
    const opencode = (id: string, model?: typeof binding): HostSession => ({
      ...row(id, true),
      agent: { id: 'opencode', instanceId: 'ext_2', name: 'OpenCode', adapter: 'pty' },
      ...(model !== undefined ? { model } : {})
    })
    const rows = [opencode('agt_0123456789ab', binding), opencode('agt_ba9876543210'), row('agt_aaaaaaaaaaaa', true)]
    let cb: ((id: string, s: AgentTerminalSignal) => void) | null = null
    const terminals: Pick<AgentTerminalsPort, 'subscribe' | 'list' | 'turnOf' | 'record'> = {
      subscribe: (f) => {
        cb = f
        return () => {}
      },
      list: () => rows,
      turnOf: () => ({ alive: true, state: 'working', prompt: null }),
      record: () => undefined
    }
    const sent: HostMessage[] = []
    const push = attachAgentTerminalPush({ terminals, broadcast: (m) => sent.push(m) })
    for (const r of rows) cb!(r.id, { state: 'unknown', prompt: null, alive: true, notify: false })
    expect(sent[0]).toMatchObject({ id: 'agt_0123456789ab', model: binding })
    expect(sent[1]).toMatchObject({ id: 'agt_ba9876543210', model: null })
    expect(sent[2]).not.toHaveProperty('model')
    const told: HostMessage[] = []
    push.greeted((m) => told.push(m), new Set([HOST_YIELD_AGENT_TERMINALS]))
    expect(told.map((m) => (m as { model?: unknown }).model)).toEqual([binding, null, undefined])
  })

  it('a throwing broadcast costs the manager nothing', () => {
    const f = fakeTerminals({})
    attachAgentTerminalPush({
      terminals: f.terminals,
      broadcast: () => {
        throw new Error('socket gone')
      },
      log: () => {}
    })
    expect(() => f.tell('agt_0123456789ab', { state: 'working', prompt: null, alive: true, notify: false })).not.toThrow()
  })
})
